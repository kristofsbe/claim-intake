import {
  type BBox,
  BBox as BBoxSchema,
  type ClaimDetail,
  ClaimId,
  ClaimsApi,
  type DecisionReason,
  type Extraction,
  fieldGroups,
  fieldLabels,
  getFieldValue,
  pageImagePath,
  type ReviewAction,
  type RuleResult,
  roleOf,
  ruleTitles,
  type TimelineEvent
} from "@claim-intake/domain"
import { Effect, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Mount, UiHttpApi, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { GetClaim } from "../../claims/queries/GetClaim.ts"
import { ListClaims } from "../../claims/queries/ListClaims.ts"
import { ClaimsClient } from "../../claims/services/ClaimsClient.ts"
import { clockSubscription } from "../../components/Clock.ts"
import {
  clock,
  confidenceLevel,
  deadlineLabel,
  decisionLabels,
  isProcessing,
  longDate,
  money,
  ruleStatusLabels,
  userNames,
  when,
  workflowLabel
} from "../../components/format.ts"
import { Preferences } from "../../components/Preferences.ts"
import { AppRoute } from "../../routes.ts"

// ---------------------------------------------------------------------------
// The decision Command, derived from the `decide` endpoint. A success writes
// the returned claim into this claim's `GetClaim` entry (no refetch needed) and
// makes the list stale.

export class DecideClaim extends UiHttpApi.CommandService<DecideClaim>()("claims/DecideClaim", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "decide",
  writes: (claim, { params }) => [GetClaim.set({ params }, claim)],
  invalidates: () => [ListClaims]
}) {}

// ---------------------------------------------------------------------------
// Mounts: the only DOM work on this page. Both run on the element they sit on,
// and react to `changes` after each commit, so the zoom has already been laid
// out when the viewer scrolls.

/** Scrolls the page viewer so `box` is centred, each time `seq` changes. */
const ScrollToBox = Mount.make(
  "ScrollToBox",
  { args: { box: Schema.NullOr(BBoxSchema), seq: Schema.Number } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ box, seq }) =>
      Effect.sync(() => {
        const frame = node.firstElementChild
        if (seq === 0 || box === null || !(frame instanceof HTMLElement)) return
        const cx = (box.x + box.width / 2) * frame.offsetWidth + frame.offsetLeft
        const cy = (box.y + box.height / 2) * frame.offsetHeight + frame.offsetTop
        node.scrollTo({ left: cx - node.clientWidth / 2, top: cy - node.clientHeight / 2, behavior: "smooth" })
      })
    ).pipe(Effect.as(Component.noop))
)

/** Scrolls the field row for `path` into view, each time `seq` changes. */
const RevealField = Mount.make(
  "RevealField",
  { args: { path: Schema.NullOr(Schema.String), seq: Schema.Number } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ path, seq }) =>
      Effect.sync(() => {
        if (seq === 0 || path === null) return
        node.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })
      })
    ).pipe(Effect.as(Component.noop))
)

// ---------------------------------------------------------------------------

const Dialog = Schema.NullOr(Schema.Literals(["reject", "request_info"]))
const Notice = Schema.NullOr(Schema.Struct({ tone: Schema.Literals(["ok", "bad"]), text: Schema.String }))

export const ClaimPageMessage = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Number },
  HoveredField: { path: Schema.NullOr(Schema.String) },
  ClickedField: { path: Schema.String },
  ClickedBox: { path: Schema.String },
  ClickedZoom: { zoom: Schema.Number },
  ClickedAction: { action: Schema.Literals(["approve", "reject", "request_info"]) },
  UpdatedReason: { reason: Schema.String },
  SubmittedReasonForm: {},
  CancelledDialog: {},
  SucceededDecide: { text: Schema.String },
  FailedDecide: { text: Schema.String },
  ClickedDismissNotice: {}
})

const MIN_ZOOM = 0.5
const MAX_ZOOM = 3
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 4) / 4))

const ClaimPageDef = Html.component({
  name: "ClaimPage",
  props: Schema.Struct({ id: ClaimId }),
  model: Schema.Struct({
    now: Schema.Number,
    hovered: Schema.NullOr(Schema.String),
    focused: Schema.NullOr(Schema.String),
    /** Bumped on every field click, so clicking the same field scrolls again. */
    scrollSeq: Schema.Number,
    revealSeq: Schema.Number,
    zoom: Schema.Number,
    dialog: Dialog,
    reason: Schema.String,
    notice: Notice
  }),
  message: ClaimPageMessage,
  queries: {
    claim: { query: GetClaim, args: ({ props }) => ({ params: { id: props.id } }), dropPrevious: true }
  },
  reads: { preferences: Preferences },
  restore: (model) => ({ ...model, dialog: null, notice: null, now: 0 })
})

type Model = typeof ClaimPageDef.model.Type

const boxOf = (extraction: Extraction | null, path: string | null): BBox | null =>
  path === null ? null : (extraction?.evidence[path]?.source?.box ?? null)

const actionLabels: Record<ReviewAction, string> = {
  approve: "Approve",
  reject: "Reject",
  request_info: "Request info"
}

/** Which actions the current user may take, and why not otherwise. */
const allowedActions = (claim: ClaimDetail, user: "hanne" | "mathieu" | "system") => {
  const state = claim.summary.state
  if (state === "waiting_review") return { enabled: true, hint: null }
  if (state === "waiting_second_approval") {
    if (roleOf(user) !== "manager") return { enabled: false, hint: "Waiting for a manager's second approval." }
    if (claim.firstApprovalBy === user) return { enabled: false, hint: "You gave the first approval." }
    return { enabled: true, hint: `First approval by ${userNames[claim.firstApprovalBy ?? "system"]}.` }
  }
  return { enabled: false, hint: null }
}

// ---------------------------------------------------------------------------
// Fragments

const pageViewer = ClaimPageDef.fragment((h, claim: ClaimDetail, model: Model) => {
  const evidence = claim.extraction?.evidence ?? {}
  const boxes = Object.entries(evidence).flatMap(([path, e]) =>
    e.source !== null && e.source.page === 1 ? [{ path, box: e.source.box, confidence: e.confidence }] : []
  )
  const zoomButton = (label: string, zoom: number, aria: string) =>
    h.button
      .class("icon-button")
      .attrs({ type: "button", "aria-label": aria, title: aria })
      .disabled(zoom === model.zoom || zoom < MIN_ZOOM || zoom > MAX_ZOOM)
      .on("click", ClaimPageMessage.ClickedZoom({ zoom: clampZoom(zoom) }))
      .children(label)

  return h.div.class("viewer").children(
    h.div.class("viewer-toolbar").children(
      h.span.class("muted").children(`Page 1 of ${claim.pages.length}`),
      h.div.class("zoom").children(
        zoomButton("−", model.zoom - 0.25, "Zoom out"),
        h.span
          .class("zoom-level")
          .attr("aria-live", "polite")
          .children(`${Math.round(model.zoom * 100)}%`),
        zoomButton("+", model.zoom + 0.25, "Zoom in"),
        h.button
          .class("text-button")
          .attr("type", "button")
          .disabled(model.zoom === 1)
          .on("click", ClaimPageMessage.ClickedZoom({ zoom: 1 }))
          .children("Fit")
      )
    ),
    h.div
      .class("viewer-scroll")
      .attr("data-testid", "viewer")
      .onMount(ScrollToBox({ box: boxOf(claim.extraction, model.focused), seq: model.scrollSeq }))
      .children(
        h.div
          .class("page-frame")
          .style({ width: `${model.zoom * 100}%` })
          .children(
            h.img.attrs({
              src: pageImagePath(claim.summary.id, 1),
              alt: `Page 1 of ${claim.summary.fileName}`,
              draggable: "false"
            }),
            boxes.map(({ box, confidence, path }) =>
              h.button
                .key(path)
                .class(
                  "box",
                  `conf-${confidenceLevel(confidence)}`,
                  model.hovered === path && "is-hovered",
                  model.focused === path && "is-focused"
                )
                .attrs({ type: "button", "data-path": path, "aria-label": `Show ${labelOf(path)}` })
                .style({
                  left: `${box.x * 100}%`,
                  top: `${box.y * 100}%`,
                  width: `${box.width * 100}%`,
                  height: `${box.height * 100}%`
                })
                .on("pointerenter", ClaimPageMessage.HoveredField({ path }))
                .on("pointerleave", ClaimPageMessage.HoveredField({ path: null }))
                .on("click", ClaimPageMessage.ClickedBox({ path }))
            )
          )
      )
  )
})

const partLabels = { partNumber: "part number", description: "description", amount: "amount" } as const
const labelOf = (path: string): string => {
  const part = /^parts\.(\d+)\.(partNumber|description|amount)$/.exec(path)
  if (part !== null) return `Part ${Number(part[1]) + 1} ${partLabels[part[2] as keyof typeof partLabels]}`
  return fieldLabels[path as keyof typeof fieldLabels] ?? path
}

const formatValue = (path: string, value: string | number | null): string => {
  if (value === null) return "—"
  if (typeof value === "number") return path === "labourHours" ? `${value} h` : money(value)
  if (path === "submitterLanguage") return value.toUpperCase()
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return longDate(value)
  return value
}

const fieldRow = ClaimPageDef.fragment(
  (h, extraction: Extraction, rules: ReadonlyArray<RuleResult>, path: string, model: Model) => {
    const value = getFieldValue(extraction.values, path)
    const evidence = extraction.evidence[path]
    const related = rules.filter((r) => r.fields.includes(path))
    const level = evidence === undefined ? null : confidenceLevel(evidence.confidence)
    return h.li.key(path).children(
      h.button
        .class(
          "field",
          model.hovered === path && "is-hovered",
          model.focused === path && "is-focused",
          evidence?.source == null && "no-source"
        )
        .attrs({ type: "button", "data-path": path })
        .on("pointerenter", ClaimPageMessage.HoveredField({ path }))
        .on("pointerleave", ClaimPageMessage.HoveredField({ path: null }))
        .on("click", ClaimPageMessage.ClickedField({ path }))
        .children(
          h.span.class("field-label").children(labelOf(path)),
          h.span.class("field-value", value === null && "muted").children(formatValue(path, value)),
          h.span.class("field-meta").children(
            related.map((r) =>
              h.span
                .key(r.rule)
                .class("rule-badge", `rule-${r.status}`)
                .attr("title", `${r.rule} ${ruleTitles[r.rule]}: ${r.message}`)
                .children(r.rule)
            ),
            level === null
              ? h.span.class("conf-dot", "conf-none").attr("title", "Not found on the page")
              : h.span.class("conf-dot", `conf-${level}`).attrs({
                  title: `Confidence ${evidence!.confidence.toFixed(2)}`,
                  "aria-label": `Confidence ${evidence!.confidence.toFixed(2)}`
                })
          )
        )
    )
  }
)

const fieldsPanel = ClaimPageDef.fragment((h, claim: ClaimDetail, extraction: Extraction, model: Model) => {
  const partPaths = extraction.values.parts.flatMap((line, i) =>
    line.partNumber === null && line.description === null && line.amount === null
      ? []
      : [`parts.${i}.partNumber`, `parts.${i}.description`, `parts.${i}.amount`]
  )
  const groups = [
    ...fieldGroups.map((g) => ({ title: g.title, paths: g.fields as ReadonlyArray<string> })),
    ...(partPaths.length > 0 ? [{ title: "Parts", paths: partPaths }] : [])
  ]
  return h.section
    .class("card")
    .attr("aria-label", "Extracted fields")
    .children(
      h.div
        .class("card-head")
        .children(
          h.h2("Extracted fields"),
          h.span
            .class("legend")
            .children(
              h.span.class("conf-dot", "conf-high"),
              "≥ 0.90",
              h.span.class("conf-dot", "conf-medium"),
              "≥ 0.80",
              h.span.class("conf-dot", "conf-low"),
              "< 0.80"
            )
        ),
      groups.map((g) =>
        h.div
          .key(g.title)
          .class("field-group")
          .children(
            h.h3(g.title),
            h.ul.class("fields").children(g.paths.map((path) => fieldRow(h, extraction, claim.rules, path, model)))
          )
      )
    )
})

const ruleIcon = { pass: "✓", fail: "✕", unknown: "?" } as const

const rulesPanel = ClaimPageDef.fragment((h, rules: ReadonlyArray<RuleResult>) =>
  h.section
    .class("card")
    .attr("aria-label", "Rules")
    .children(
      h.div
        .class("card-head")
        .children(
          h.h2("Rules"),
          h.span.class("muted").children(`${rules.filter((r) => r.status === "pass").length} of ${rules.length} pass`)
        ),
      h.ul.class("rules").children(
        rules.map((r) =>
          h.li
            .key(r.rule)
            .class("rule", `rule-${r.status}`)
            .children(
              h.span.class("rule-icon").attr("aria-label", ruleStatusLabels[r.status]).children(ruleIcon[r.status]),
              h.div(
                h.div.class("rule-title").children(h.strong(r.rule), " ", ruleTitles[r.rule]),
                h.div.class("rule-message").children(r.message),
                h.div.class("rule-fields").children(
                  r.fields.map((f) =>
                    h.button
                      .key(f)
                      .class("link-chip")
                      .attr("type", "button")
                      .on("click", ClaimPageMessage.ClickedField({ path: f }))
                      .children(labelOf(f))
                  )
                )
              )
            )
        )
      )
    )
)

const reasonCodeLabels: Record<DecisionReason["code"], string> = {
  rule_failed: "Rule failed",
  rule_unknown: "Rule unknown",
  out_of_warranty: "Out of warranty",
  missing_field: "Missing field",
  low_confidence: "Low confidence",
  low_document_confidence: "Low document confidence",
  amount_over_auto_limit: "Over auto limit",
  four_eyes_required: "Four eyes"
}

const decisionPanel = ClaimPageDef.fragment((h, claim: ClaimDetail) =>
  claim.decision === null
    ? null
    : h.section
        .class("card")
        .attr("aria-label", "Decision")
        .children(
          h.div
            .class("card-head")
            .children(
              h.h2("Decision"),
              h.span
                .class("badge", `decision-${claim.decision.outcome}`)
                .children(decisionLabels[claim.decision.outcome])
            ),
          claim.decision.reasons.length === 0
            ? h.p.class("muted").children("All rules pass and the amount is within the auto-approve limit.")
            : h.ul.class("reasons").children(
                claim.decision.reasons.map((r, i) =>
                  h.li.key(String(i)).children(
                    h.span.class("chip", "chip-muted").children(reasonCodeLabels[r.code]),
                    h.span(r.message),
                    r.subject !== null &&
                      claim.extraction !== null &&
                      r.subject in claim.extraction.evidence &&
                      h.button
                        .class("link-chip")
                        .attr("type", "button")
                        .on("click", ClaimPageMessage.ClickedField({ path: r.subject }))
                        .children(`Show ${labelOf(r.subject)}`)
                  )
                )
              ),
          claim.decision.requiresSecondApproval &&
            h.p.class("note").children("Four-eyes: approving needs a manager's second approval."),
          claim.closeReason !== null && h.p.class("note").children(`Closed: ${claim.closeReason}`),
          claim.crmCaseId !== null && h.p.class("note").children(`CRM case ${claim.crmCaseId}`)
        )
)

const timelineIcons: Record<TimelineEvent["kind"], string> = {
  received: "↓",
  step: "•",
  ai_call: "✦",
  rules: "≡",
  decision: "◆",
  wait_started: "◷",
  reminder_sent: "!",
  escalated: "⇧",
  stale: "◌",
  human_action: "✎",
  correction: "✎",
  crm_case: "▣",
  email: "✉",
  closed: "■",
  error: "✕"
}

const timelinePanel = ClaimPageDef.fragment((h, claim: ClaimDetail) =>
  h.section
    .class("card")
    .attr("aria-label", "Timeline")
    .children(
      h.div
        .class("card-head")
        .children(h.h2("Timeline"), h.span.class("muted").children(`AI cost $${claim.totalCostUsd.toFixed(4)}`)),
      h.ol.class("timeline").children(
        [...claim.timeline].reverse().map((e) =>
          h.li
            .key(String(e.id))
            .class("event", `event-${e.kind}`)
            .children(
              h.span.class("event-icon").attr("aria-hidden", "true").children(timelineIcons[e.kind]),
              h.div
                .class("event-body")
                .children(
                  h.div
                    .class("event-title")
                    .children(
                      e.title,
                      e.actor !== null &&
                        e.actor !== "system" &&
                        h.span.class("sub").children(` · ${userNames[e.actor]}`)
                    ),
                  e.detail !== "" && h.div.class("sub").children(e.detail),
                  e.ai !== null &&
                    h.div
                      .class("ai")
                      .children(
                        `${e.ai.model} · ${e.ai.inputTokens + e.ai.outputTokens} tokens · ${(e.ai.latencyMs / 1000).toFixed(1)} s · $${e.ai.costUsd.toFixed(4)}`
                      )
                ),
              h.time
                .class("event-time")
                .attrs({ datetime: e.at, title: when(e.at) })
                .children(clock(e.at))
            )
        )
      )
    )
)

const reasonDialog = ClaimPageDef.fragment((h, model: Model) =>
  h.dialog
    .class("dialog")
    .attr("aria-label", model.dialog === "reject" ? "Reject claim" : "Request information")
    .modal(model.dialog !== null)
    .on("cancel", ClaimPageMessage.CancelledDialog())
    .children(
      h.form.on("submit", ClaimPageMessage.SubmittedReasonForm()).children(
        h.h2(model.dialog === "reject" ? "Reject this claim?" : "Request information"),
        h.p
          .class("muted")
          .children(
            model.dialog === "reject"
              ? "The claimant is told why. This closes the claim."
              : "The claimant gets an email in their language; the claim waits for their reply."
          ),
        h.label.class("stack").children(
          h.span(model.dialog === "reject" ? "Reason" : "What do you need?"),
          h.textarea
            .attrs({ rows: "4", required: "" })
            .value(model.reason)
            .on("input", ({ value }) => ClaimPageMessage.UpdatedReason({ reason: value }))
        ),
        h.div.class("dialog-actions").children(
          h.button
            .class("button")
            .attr("type", "button")
            .on("click", ClaimPageMessage.CancelledDialog())
            .children("Cancel"),
          h.button
            .class("button", model.dialog === "reject" ? "button-danger" : "button-primary")
            .attr("type", "submit")
            .disabled(model.reason.trim() === "" || h.isRunning(DecideClaim))
            .children(model.dialog === "reject" ? "Reject claim" : "Send request")
        )
      )
    )
)

const header = ClaimPageDef.fragment((h, claim: ClaimDetail, model: Model) => {
  const s = claim.summary
  const user = h.reads.preferences.user
  const { enabled, hint } = allowedActions(claim, user)
  const busy = h.isRunning(DecideClaim)
  const action = (a: ReviewAction, cls: string) =>
    h.button
      .class("button", cls)
      .attr("type", "button")
      .disabled(!enabled || busy)
      .on("click", ClaimPageMessage.ClickedAction({ action: a }))
      .children(actionLabels[a])
  return h.header
    .class("claim-head")
    .children(
      h.div(
        h.a.class("back").attr("href", AppRoute.Claims.href()).children("← All claims"),
        h.h1(s.submitterName ?? s.fileName),
        h.div
          .class("claim-meta")
          .children(
            h.span.class("mono").children(s.id),
            h.span(s.fileName),
            h.span(`received ${when(s.receivedAt)}`),
            s.brand !== null && h.span(`${s.model ?? s.brand}`),
            s.totalAmount !== null && h.span.class("strong").children(money(s.totalAmount))
          ),
        h.div
          .class("claim-status")
          .children(
            h.span.class("state-pill", isProcessing(s.state) && "is-processing").children(workflowLabel(s, model.now)),
            s.flags.reminded && h.span.class("chip", "chip-warn").children("reminded"),
            s.flags.escalated && h.span.class("chip", "chip-bad").children("escalated"),
            s.flags.stale && h.span.class("chip", "chip-muted").children("stale"),
            deadlineLabel(s, model.now) !== null && h.span.class("sub").children(deadlineLabel(s, model.now)),
            s.assignee !== null && h.span.class("sub").children(`assigned to ${userNames[s.assignee]}`)
          )
      ),
      (s.state === "waiting_review" || s.state === "waiting_second_approval") &&
        h.div
          .class("actions")
          .children(
            h.div
              .class("action-buttons")
              .children(
                action("request_info", "button-quiet"),
                action("reject", "button-danger"),
                action("approve", "button-primary")
              ),
            h.span.class("sub").children(hint ?? `Acting as ${userNames[user]} (${roleOf(user)})`)
          )
    )
})

// ---------------------------------------------------------------------------

const runDecide = (id: ClaimId, actor: "hanne" | "mathieu" | "system", action: ReviewAction, reason: string | null) =>
  DecideClaim.make({ params: { id }, payload: { actor, action, reason } }).pipe(
    Command.match({
      onSuccess: (claim) =>
        ClaimPageMessage.SucceededDecide({
          text:
            claim.summary.state === "waiting_second_approval"
              ? "Approved. Waiting for a manager's second approval."
              : claim.summary.state === "waiting_info"
                ? "Information requested from the claimant."
                : `Claim closed as ${claim.summary.finalOutcome ?? "done"}.`
        }),
      onFailure: (error) =>
        ClaimPageMessage.FailedDecide({
          text:
            error._tag === "ActionNotAllowed"
              ? error.message
              : error._tag === "ClaimNotFound"
                ? "This claim no longer exists."
                : "The decision couldn't be sent. Try again."
        })
    })
  )

export const ClaimPageNoDeps = ClaimPageDef.make({
  init: () => ({
    now: 0,
    hovered: null,
    focused: null,
    scrollSeq: 0,
    revealSeq: 0,
    zoom: 1,
    dialog: null,
    reason: "",
    notice: null
  }),
  update: {
    Ticked: ($, { now }) => $.evolve({ now }),
    HoveredField: ($, { path }) => $.evolve({ hovered: path }),
    ClickedField: ($, { path }) => {
      const claim = $.queries.claim
      const box = AsyncResult.isSuccess(claim) ? boxOf(claim.value.extraction, path) : null
      return $.evolve({
        focused: path,
        scrollSeq: (n) => n + 1,
        // Zoom so the value fills about 40% of the viewer, but never zoom out.
        zoom: (z) => (box === null ? z : Math.max(z, clampZoom(Math.min(2, 0.4 / box.width))))
      })
    },
    ClickedBox: ($, { path }) => $.evolve({ focused: path, revealSeq: (n) => n + 1 }),
    ClickedZoom: ($, { zoom }) => $.evolve({ zoom: clampZoom(zoom) }),
    ClickedAction: ($, { action }) =>
      action === "approve"
        ? $.evolve({ notice: null }).run(runDecide($.props.id, $.reads.preferences.user, "approve", null))
        : $.evolve({ dialog: action, reason: "", notice: null }),
    UpdatedReason: ($, { reason }) => $.evolve({ reason }),
    SubmittedReasonForm: ($) =>
      $.model.dialog === null || $.model.reason.trim() === ""
        ? $.model
        : $.evolve({ dialog: null }).run(
            runDecide($.props.id, $.reads.preferences.user, $.model.dialog, $.model.reason.trim())
          ),
    CancelledDialog: ($) => $.evolve({ dialog: null }),
    SucceededDecide: ($, { text }) => $.evolve({ notice: { tone: "ok", text } }),
    FailedDecide: ($, { text }) => $.evolve({ notice: { tone: "bad", text } }),
    ClickedDismissNotice: ($) => $.evolve({ notice: null })
  },
  subscriptions: () => [clockSubscription((now) => ClaimPageMessage.Ticked({ now }))],
  head: ({ props, queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.claim)
        ? (queries.claim.value.summary.submitterName ?? queries.claim.value.summary.fileName)
        : `Claim ${props.id}`
    )
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.claim, {
      onInitial: () => h.section.class("page").children(h.div.class("card", "empty").children("Loading claim…")),
      onFailure: (failure) =>
        h.section.class("page").children(
          h.div
            .class("card", "empty", "error")
            .attr("role", "alert")
            .children(
              Option.exists(AsyncResult.error(failure), (e) => e._tag === "ClaimNotFound")
                ? "This claim doesn't exist."
                : "The claim couldn't be loaded.",
              " ",
              h.a.attr("href", AppRoute.Claims.href()).children("Back to all claims")
            )
        ),
      onSuccess: ({ value: claim }) =>
        h.section.class("page", "claim-page").children(
          header(h, claim, model),
          model.notice !== null &&
            h.div
              .class("notice", `notice-${model.notice.tone}`)
              .attr("role", "status")
              .children(
                h.span(model.notice.text),
                h.button
                  .class("icon-button")
                  .attrs({ type: "button", "aria-label": "Dismiss" })
                  .on("click", ClaimPageMessage.ClickedDismissNotice())
                  .children("×")
              ),
          h.div.class("claim-grid").children(
            pageViewer(h, claim, model),
            h.div
              .class("claim-side")
              .onMount(RevealField({ path: model.focused, seq: model.revealSeq }))
              .children(
                claim.extraction === null
                  ? h.section
                      .class("card", "empty")
                      .children(
                        isProcessing(claim.summary.state)
                          ? [
                              h.span.class("spinner"),
                              "Reading the document… fields appear here when extraction finishes."
                            ]
                          : claim.classification !== null && claim.classification.documentType !== "claim_form"
                            ? `Not a claim: classified as ${claim.classification.documentType.replaceAll("_", " ")} (${claim.classification.reason}).`
                            : "Nothing was extracted from this document."
                      )
                  : fieldsPanel(h, claim, claim.extraction, model),
                claim.rules.length > 0 && rulesPanel(h, claim.rules),
                decisionPanel(h, claim),
                timelinePanel(h, claim)
              )
          ),
          reasonDialog(h, model)
        )
    })
})

export const ClaimPage = ClaimPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetClaim.layer, ListClaims.layer, DecideClaim.layer).pipe(Layer.provide(ClaimsClient.layer))
  )
)
