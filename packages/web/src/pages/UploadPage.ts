import { type ClaimDetail, ClaimId, type ClaimState } from "@claim-intake/domain"
import { ByteSize, Layer, Option, Predicate, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { FileDrop, FileDropRejectReason } from "effect/ui/kit"
import { ClaimsClient } from "../ClaimsClient.ts"
import { GetClaim } from "../claims/GetClaim.ts"
import { ListClaims } from "../claims/ListClaims.ts"
import { uploadWithProgress } from "../claims/upload.ts"
import { clockSubscription } from "../components/Clock.ts"
import {
  decisionLabels,
  fileSize,
  isProcessing,
  money,
  outcomeLabels,
  stateLabels,
  stateTone
} from "../components/format.ts"
import { Icon } from "../components/Icon.ts"
import { ConnectionLost, withPrevious } from "../components/Stale.ts"
import { AppRoute } from "../routes.ts"

const MAX_BYTES = 10 * 1024 * 1024
const accept = [".pdf", ".jpg", ".jpeg", ".png", "application/pdf", "image/jpeg", "image/png"]

const Upload = Schema.Struct({
  key: Schema.String,
  fileName: Schema.String,
  size: Schema.Number,
  mediaType: Schema.String,
  status: Schema.Literals(["uploading", "uploaded", "failed"]),
  loaded: Schema.Number,
  claimId: Schema.NullOr(ClaimId),
  duplicate: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
type Upload = typeof Upload.Type

// A `File` is not plain data, so it never goes in the Model: a message
// carries it to `update`, which hands it to the upload Command.
const Files = Schema.Array(Schema.instanceOf(File))

export const UploadPageMessage = UiSchema.TaggedEnum({
  PickedFiles: { files: Files },
  RejectedFiles: { names: Schema.Array(Schema.String), reason: FileDropRejectReason },
  ProgressedUpload: { key: Schema.String, loaded: Schema.Number, total: Schema.Number },
  SucceededUpload: { key: Schema.String, id: ClaimId, duplicate: Schema.Boolean },
  FailedUpload: { key: Schema.String, reason: Schema.String },
  ClickedCancelUpload: { key: Schema.String },
  ClickedClearFinished: {},
  ClickedDismissRejection: {},
  Ticked: { now: Schema.Number }
})

/**
 * `POST /v1/claims` as multipart, with upload progress. The derived client
 * can't send multipart, and fetch can't report upload progress, so this
 * Command streams the XHR's progress events and then its result. One group
 * per upload: several uploads run side by side, and each can be cancelled.
 */
export class UploadClaim extends Command.Service<UploadClaim>()("claims/UploadClaim", {
  args: { key: Schema.String, file: Schema.instanceOf(File) },
  success: UploadPageMessage,
  stream: true,
  group: ["key"],
  invalidates: () => [ListClaims]
}) {
  static readonly layer = this.toLayer(({ file, key }) =>
    uploadWithProgress(file).pipe(
      Stream.map((event) =>
        event._tag === "Progress"
          ? UploadPageMessage.ProgressedUpload({ key, loaded: event.loaded, total: event.total })
          : event._tag === "Uploaded"
            ? UploadPageMessage.SucceededUpload({ key, id: event.result.id, duplicate: event.result.duplicate })
            : UploadPageMessage.FailedUpload({ key, reason: event.reason })
      )
    )
  )
}

const rejectionText = (names: ReadonlyArray<string>, reason: typeof FileDropRejectReason.Type) => {
  const list = names.join(", ")
  return reason === "invalid-type"
    ? `${list}: only PDF, JPG and PNG files are accepted.`
    : reason === "file-too-large"
      ? `${list}: larger than 10 MB.`
      : "Too many files at once."
}

// ---------------------------------------------------------------------------
// Workflow progress

const steps = ["Received", "Preparing", "Classifying", "Extracting", "Validating", "Decision"] as const

const stepIndex: Record<ClaimState, number> = {
  received: 0,
  preparing: 1,
  classifying: 2,
  extracting: 3,
  validating: 4,
  finalising: 5,
  waiting_triage: 5,
  waiting_review: 5,
  waiting_second_approval: 5,
  waiting_info: 5,
  closed: 5,
  failed: 5
}

type StepStatus = "done" | "active" | "pending" | "skipped" | "failed"

/** The workflow's step names (`Failed at <step>`) and the stepper step they belong to. */
const failedStepIndex: Record<string, number> = { prepare: 1, ocr: 1, classify: 2, extract: 3, validate: 4 }

/**
 * Where a failed claim stopped: the step named by its `Failed at <step>` event
 * (later steps, such as CRM or the email, count as the decision step), else the
 * first step whose output is missing.
 */
const failedAt = (claim: ClaimDetail): number => {
  const title = claim.timeline.findLast((e) => e.kind === "error")?.title
  const step = title === undefined ? null : /^Failed at (\w+)/i.exec(title)?.[1]?.toLowerCase()
  if (step != null) return failedStepIndex[step] ?? 5
  if (claim.pages.length === 0) return 1
  if (claim.classification === null) return 2
  if (claim.extraction === null && claim.summary.finalOutcome !== "not_a_claim") return 3
  if (claim.rules.length === 0 && claim.extraction !== null) return 4
  return 5
}

const stepStatuses = (claim: ClaimDetail): ReadonlyArray<StepStatus> => {
  const s = claim.summary
  const failed = s.state === "failed"
  const current = failed ? failedAt(claim) : stepIndex[s.state]
  const notAClaim = s.finalOutcome === "not_a_claim"
  return steps.map((_, i) => {
    // Extraction and validation run only for claims: skipped once a person
    // closed it as not a claim, not started while they triage it.
    if (notAClaim && (i === 3 || i === 4)) return "skipped"
    if (s.state === "waiting_triage" && (i === 3 || i === 4)) return "pending"
    if (i < current) return "done"
    if (i > current) return failed ? "skipped" : "pending"
    if (failed) return "failed"
    return isProcessing(s.state) ? "active" : "done"
  })
}

/** What the decision step says once the workflow is through. */
const outcomeText = (claim: ClaimDetail): string => {
  const s = claim.summary
  if (s.state === "closed" && s.finalOutcome !== null) {
    if (s.finalOutcome === "approved" && claim.decision?.outcome === "auto_approve" && claim.firstApprovalBy === null) {
      return claim.timeline.some((e) => e.kind === "human_action") ? "Approved" : "Auto-approved"
    }
    return s.finalOutcome === "not_a_claim" ? "Closed as not a claim" : outcomeLabels[s.finalOutcome]
  }
  if (s.state === "finalising") return "Finalising…"
  if (s.state === "failed") return "Failed"
  return isProcessing(s.state) ? "Decision" : stateLabels[s.state]
}

/** The decision step's marker: waiting, approved, rejected or not a claim. */
const outcomeIcon = (claim: ClaimDetail) => {
  const s = claim.summary
  if (s.state === "closed")
    return s.finalOutcome === "rejected" ? "x" : s.finalOutcome === "not_a_claim" ? "minus" : "check"
  return s.state === "failed" ? "x" : isProcessing(s.state) ? "check" : "hourglass"
}

/** "12 s", "1 min 05 s": rounded to whole seconds first, so never "1 min 60 s". */
const elapsed = (from: string, to: number) => {
  const total = Math.round(Math.max(0, to - Date.parse(from)) / 1000)
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, "0")} s`
}

// ---------------------------------------------------------------------------

const UploadPageDef = Html.component({
  name: "UploadPage",
  props: Schema.Struct({}),
  model: Schema.Struct({
    uploads: Schema.Array(Upload),
    nextKey: Schema.Number,
    /** One message per rejection reason of the last pick or drop. */
    rejections: Schema.Array(Schema.Struct({ reason: FileDropRejectReason, text: Schema.String })),
    now: Schema.Number
  }),
  message: UploadPageMessage,
  queries: {
    claims: {
      queryMany: GetClaim,
      args: ({ model }) =>
        [...new Set(model.uploads.flatMap((u) => (u.claimId === null ? [] : [u.claimId])))].map((id) => ({
          params: { id }
        }))
    }
  },
  // A request in flight doesn't survive leaving the page: after Back it would
  // wait forever, so it shows as interrupted instead.
  restore: (model) => ({
    ...model,
    rejections: [],
    now: 0,
    uploads: model.uploads.map((u) =>
      u.status === "uploading" ? { ...u, status: "failed" as const, error: "Interrupted: you left the page." } : u
    )
  })
})

type Model = typeof UploadPageDef.model.Type

const patch = (uploads: ReadonlyArray<Upload>, key: string, f: (u: Upload) => Upload) =>
  uploads.map((u) => (u.key === key ? f(u) : u))

const stepper = UploadPageDef.fragment((h, claim: ClaimDetail) => {
  const statuses = stepStatuses(claim)
  return h.ol
    .class("stepper")
    .attr("aria-label", "Workflow progress")
    .children(
      steps.map((label, i) => {
        const status = statuses[i] ?? "pending"
        const text =
          status === "failed"
            ? `${i === 5 ? "Decision" : label} failed`
            : i === 5 && status !== "pending" && status !== "skipped"
              ? outcomeText(claim)
              : label
        return h.li
          .key(label)
          .class("step", `step-${status}`, i === 5 && status === "done" && `step-outcome-${stateTone(claim.summary)}`)
          .attrs({ "aria-current": status === "active" ? "step" : undefined, "data-step": label.toLowerCase() })
          .children(
            h.span
              .class("step-marker")
              .attr("aria-hidden", "true")
              .children(
                status === "done"
                  ? Icon(h, i === 5 ? outcomeIcon(claim) : "check")
                  : status === "failed"
                    ? Icon(h, "x")
                    : status === "skipped"
                      ? Icon(h, "minus")
                      : status === "active"
                        ? h.span.class("step-spinner")
                        : String(i + 1)
              ),
            h.span.class("step-label").children(text),
            h.span
              .class("visually-hidden")
              .children(
                status === "done"
                  ? " (done)"
                  : status === "active"
                    ? " (in progress)"
                    : status === "skipped"
                      ? claim.summary.state === "failed"
                        ? " (not reached)"
                        : " (skipped)"
                      : status === "failed"
                        ? " (failed)"
                        : ""
              )
          )
      })
    )
})

const claimProgress = UploadPageDef.fragment((h, upload: Upload, claim: ClaimDetail, model: Model) => {
  const s = claim.summary
  const latest = claim.timeline.at(-1)
  const href = AppRoute.Claim.href({ params: { id: s.id } })
  const done = !isProcessing(s.state)
  return h.div.class("upload-progress").children(
    upload.duplicate &&
      h.div
        .class("banner", "banner-warn")
        .attr("data-testid", "duplicate")
        .children(
          Icon(h, "copy"),
          h.div(
            h.strong("Already received."),
            ` This exact file was submitted before as `,
            h.a.attr("href", href).children(s.id),
            ` (${s.state === "closed" && s.finalOutcome !== null ? outcomeLabels[s.finalOutcome].toLowerCase() : stateLabels[s.state].toLowerCase()}). No new claim was created.`
          )
        ),
    !upload.duplicate && stepper(h, claim),
    !upload.duplicate &&
      h.div
        .class("upload-activity")
        .attr("aria-live", "polite")
        .children(
          latest !== undefined &&
            h.span
              .class("activity-latest")
              .children(
                done ? Icon(h, "check") : h.span.class("spinner", "spinner-small"),
                h.span.class("strong").children(latest.title),
                latest.detail !== "" && h.span.class("muted").children(latest.detail)
              ),
          h.span
            .class("muted", "nowrap")
            .children(
              model.now === 0
                ? ""
                : done && latest !== undefined
                  ? `done in ${elapsed(s.receivedAt, Date.parse(latest.at))}`
                  : `${elapsed(s.receivedAt, model.now)} elapsed`
            )
        ),
    done &&
      h.div.class("upload-result").children(
        h.div
          .class("upload-facts")
          .children(
            s.submitterName !== null && h.span.class("strong").children(s.submitterName),
            s.model !== null && h.span(s.model),
            s.totalAmount !== null && h.span(money(s.totalAmount)),
            s.decision !== null && h.span.class("badge", `decision-${s.decision}`).children(decisionLabels[s.decision]),
            claim.decision?.requiresSecondApproval === true && h.span.class("chip", "chip-muted").children("four-eyes")
          ),
        h.a
          .class("button", "button-primary", "button-small")
          .attrs({ href, "data-testid": "open-claim" })
          .children(upload.duplicate ? "Open existing claim" : "Open review screen", Icon(h, "arrowRight"))
      ),
    !done && h.a.class("text-link").attr("href", href).children("Watch on the review screen", Icon(h, "arrowRight"))
  )
})

/** The claim behind an upload: its progress, the last progress seen with a banner, or why it can't be shown. */
const claimState = UploadPageDef.fragment(
  (h, upload: Upload, claim: AsyncResult.AsyncResult<ClaimDetail, unknown> | undefined, model: Model) => {
    if (claim === undefined || AsyncResult.isInitial(claim))
      return h.div.class("upload-activity").children(h.span.class("spinner", "spinner-small"), "Starting the workflow…")
    const { result, stale } = withPrevious(claim)
    if (AsyncResult.isSuccess(result))
      return [stale && ConnectionLost(h), claimProgress(h, upload, result.value, model)]
    const notFound = AsyncResult.isFailure(result) && Option.exists(AsyncResult.error(result), isNotFound)
    return h.p
      .class("upload-error")
      .attrs({ role: "alert", "data-testid": "claim-error" })
      .children(
        notFound
          ? "The server doesn't know this claim (any more)."
          : "The claim's progress couldn't be loaded. Retrying…"
      )
  }
)

const isNotFound = (e: unknown) => Predicate.isTagged(e, "ClaimNotFound")

const uploadCard = UploadPageDef.fragment(
  (h, upload: Upload, claim: AsyncResult.AsyncResult<ClaimDetail, unknown> | undefined, model: Model) => {
    const percent = upload.size === 0 ? 100 : Math.min(100, Math.round((upload.loaded / upload.size) * 100))
    return h.li
      .key(upload.key)
      .class("card", "upload-card", `upload-${upload.status}`)
      .attrs({ "data-testid": "upload", "aria-label": upload.fileName })
      .children(
        h.div.class("upload-head").children(
          h.span.class("file-icon").children(Icon(h, upload.mediaType.startsWith("image/") ? "image" : "file")),
          h.div
            .class("upload-name")
            .children(
              h.span.class("strong").children(upload.fileName),
              h.span
                .class("muted")
                .children(`${fileSize(upload.size)}${upload.claimId === null ? "" : ` · ${upload.claimId}`}`)
            ),
          upload.status === "uploading"
            ? h.div.class("upload-status").children(
                h.span.class("muted").children(`Uploading ${percent}%`),
                h.button
                  .class("button", "button-small", "button-quiet")
                  .attr("type", "button")
                  .on("click", UploadPageMessage.ClickedCancelUpload({ key: upload.key }))
                  .children("Cancel")
              )
            : upload.status === "failed"
              ? h.span.class("chip", "chip-bad").children("Upload failed")
              : upload.duplicate
                ? h.span.class("chip", "chip-warn").children("Duplicate")
                : h.span.class("chip", "chip-ok").children("Uploaded")
        ),
        upload.status === "uploading" &&
          h.div
            .class("progress")
            .attrs({
              role: "progressbar",
              "aria-label": `Uploading ${upload.fileName}`,
              "aria-valuemin": "0",
              "aria-valuemax": "100",
              "aria-valuenow": String(percent)
            })
            .children(h.span.class("progress-fill").style({ width: `${percent}%` })),
        upload.status === "failed" &&
          h.p
            .class("upload-error")
            .attr("role", "alert")
            .children(upload.error ?? "Failed."),
        upload.status === "uploaded" && claimState(h, upload, claim, model)
      )
  }
)

export const UploadPageNoDeps = UploadPageDef.make({
  init: () => ({ uploads: [], nextKey: 1, rejections: [], now: 0 }),
  update: {
    PickedFiles: ($, { files }) => {
      const added = files.map((file, i) => ({ file, key: `u${$.model.nextKey + i}` }))
      return $.evolve({
        rejections: [],
        nextKey: (n) => n + files.length,
        uploads: (uploads) => [
          ...added
            .map(
              ({ file, key }): Upload => ({
                key,
                fileName: file.name,
                size: file.size,
                mediaType: file.type,
                status: "uploading",
                loaded: 0,
                claimId: null,
                duplicate: false,
                error: null
              })
            )
            .reverse(),
          ...uploads
        ]
      }).run(...added.map(({ file, key }) => UploadClaim.make({ key, file })))
    },
    // FileDrop emits one Rejected per reason, after Picked (which clears them):
    // keep one message per reason, the latest.
    RejectedFiles: ($, { names, reason }) =>
      $.evolve({
        rejections: (rs) => [...rs.filter((r) => r.reason !== reason), { reason, text: rejectionText(names, reason) }]
      }),
    ProgressedUpload: ($, { key, loaded, total }) =>
      $.evolve({ uploads: (us) => patch(us, key, (u) => ({ ...u, loaded, size: total > 0 ? total : u.size })) }),
    SucceededUpload: ($, { duplicate, id, key }) =>
      $.evolve({
        uploads: (us) => patch(us, key, (u) => ({ ...u, status: "uploaded", loaded: u.size, claimId: id, duplicate }))
      }),
    FailedUpload: ($, { key, reason }) =>
      $.evolve({ uploads: (us) => patch(us, key, (u) => ({ ...u, status: "failed", error: reason })) }),
    ClickedCancelUpload: ($, { key }) =>
      $.evolve({
        uploads: (us) => patch(us, key, (u) => ({ ...u, status: "failed", error: "Cancelled." }))
      }).run(Command.interrupt(UploadClaim, { key })),
    ClickedClearFinished: ($) => {
      const done = new Set(
        $.queries.claims.flatMap(({ args, result }) =>
          AsyncResult.isSuccess(result) && !isProcessing(result.value.summary.state) ? [args.params.id] : []
        )
      )
      return $.evolve({
        uploads: (us) => us.filter((u) => u.status === "uploading" || (u.claimId !== null && !done.has(u.claimId)))
      })
    },
    ClickedDismissRejection: ($) => $.evolve({ rejections: [] }),
    Ticked: ($, { now }) => $.evolve({ now })
  },
  subscriptions: () => [clockSubscription((now) => UploadPageMessage.Ticked({ now }), "1 second")],
  head: () => [Head.title("Upload")],
  view: (h, model) => {
    const results = new Map(h.queries.claims.map(({ args, result }) => [args.params.id as string, result]))
    const finished = model.uploads.filter((u) => u.status !== "uploading").length
    return h.section.class("page", "upload-page").children(
      h.div
        .class("page-head")
        .children(
          h.div(
            h.h1("Upload a claim"),
            h.p
              .class("muted")
              .children(
                "Claim forms, letters, invoices or photos. Each file goes through the same workflow as an emailed claim."
              )
          )
        ),
      FileDrop(h, {
        props: { accept, multiple: true, maxSize: ByteSize.bytes(MAX_BYTES) },
        onEmit: {
          Picked: ({ files }) => UploadPageMessage.PickedFiles({ files }),
          Rejected: ({ files, reason }) => UploadPageMessage.RejectedFiles({ names: files.map((f) => f.name), reason })
        },
        view: (drop) =>
          drop
            .root(h.div.class("dropzone").attr("data-testid", "dropzone"))
            .children(
              h.span.class("dropzone-icon").children(Icon(h, "upload")),
              h.p.class("dropzone-title").children("Drop files here"),
              h.p.class("muted").children("PDF, JPG or PNG · up to 10 MB each · several at once"),
              drop
                .trigger(h.button.class("button", "button-primary").attr("aria-describedby", "upload-help"))
                .children("Choose files"),
              h.p
                .class("dropzone-help")
                .id("upload-help")
                .children("Try the generated documents in data/documents/: they come with ground truth.")
            )
      }),
      model.rejections.length > 0 &&
        h.div
          .class("notice", "notice-bad")
          .attr("role", "alert")
          .children(
            Icon(h, "alert"),
            h.span.class("rejections").children(model.rejections.map((r) => h.span.key(r.reason).children(r.text))),
            h.button
              .class("icon-button", "icon-button-ghost")
              .attrs({ type: "button", "aria-label": "Dismiss" })
              .on("click", UploadPageMessage.ClickedDismissRejection())
              .children(Icon(h, "x"))
          ),
      model.uploads.length > 0 &&
        h.div
          .class("section-head")
          .children(
            h.h2(`This session · ${model.uploads.length} upload${model.uploads.length === 1 ? "" : "s"}`),
            finished > 0 &&
              h.button
                .class("button", "button-small", "button-quiet")
                .attr("type", "button")
                .on("click", UploadPageMessage.ClickedClearFinished())
                .children("Clear finished")
          ),
      h.ul
        .class("uploads")
        .children(
          model.uploads.map((u) => uploadCard(h, u, u.claimId === null ? undefined : results.get(u.claimId), model))
        )
    )
  }
})

export const UploadPage = UploadPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetClaim.layer, ListClaims.layer, UploadClaim.layer).pipe(Layer.provide(ClaimsClient.layer))
  )
)
