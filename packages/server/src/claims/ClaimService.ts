/**
 * What the API does with claims: accept uploads and start their workflow,
 * apply reviewer actions (with the business checks the workflow engine
 * doesn't know about: who may decide, four-eyes, one decision per wait),
 * corrections and re-validation.
 */
import {
  ActionNotAllowed,
  type ClaimDetail,
  type ClaimId,
  ClaimNotFound,
  type ClaimState,
  type ClaimSummary,
  type DecideRequest,
  displayName,
  type Extraction,
  getFieldValue,
  InvalidUpload,
  roleOf,
  setFieldValue,
  type UploadResult,
  type UserId
} from "@claim-intake/domain"
import { Context, Effect, Layer, Option, type Tracer } from "effect"
import { SqlClient } from "effect/sql"
import { DurableDeferred, WorkflowEngine } from "effect/workflow"
import { AppConfig } from "../config/AppConfig.ts"
import { isSupportedMediaType } from "../document/Prepare.ts"
import { Storage } from "../storage/Storage.ts"
import { ClaimWorkflow, decisionDeferred } from "../workflow/ClaimWorkflow.ts"
import { ClaimRepo } from "./ClaimRepo.ts"
import { Pipeline } from "./Pipeline.ts"

const waitingStates: ReadonlyArray<ClaimState> = ["waiting_review", "waiting_second_approval", "waiting_info"]

const sniffMediaType = (bytes: Uint8Array, declared: string): string => {
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "application/pdf"
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png"
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg"
  return declared
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

export class ClaimService extends Context.Service<
  ClaimService,
  {
    upload(file: {
      readonly name: string
      readonly bytes: Uint8Array
      readonly contentType: string
    }): Effect.Effect<UploadResult, InvalidUpload>
    list(state?: ClaimState): Effect.Effect<ReadonlyArray<ClaimSummary>>
    get(id: string): Effect.Effect<ClaimDetail, ClaimNotFound>
    decide(id: string, req: DecideRequest): Effect.Effect<ClaimDetail, ClaimNotFound | ActionNotAllowed>
    correct(
      id: string,
      req: { readonly actor: UserId; readonly path: string; readonly value: string | number | null }
    ): Effect.Effect<ClaimDetail, ClaimNotFound | ActionNotAllowed>
    revalidate(id: string, actor: UserId): Effect.Effect<ClaimDetail, ClaimNotFound | ActionNotAllowed>
    /** Starts workflows for claims that were stored but never started (crash between insert and start). */
    readonly recover: Effect.Effect<number>
  }
>()("claim-intake/claims/ClaimService") {
  static readonly layer = Layer.effect(
    ClaimService,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const repo = yield* ClaimRepo
      const storage = yield* Storage
      const pipeline = yield* Pipeline
      const sql = yield* SqlClient.SqlClient
      const engine = yield* WorkflowEngine.WorkflowEngine

      const start = (claimId: string) =>
        ClaimWorkflow.execute({ claimId }, { discard: true }).pipe(
          Effect.provideService(WorkflowEngine.WorkflowEngine, engine),
          Effect.asVoid
        )

      const get = (id: string) =>
        repo
          .detail(id, config.langfuseHost)
          .pipe(Effect.flatMap((d) => (d ? Effect.succeed(d) : Effect.fail(new ClaimNotFound({ id })))))

      const upload = Effect.fn("ClaimService.upload")(function* (file: {
        readonly name: string
        readonly bytes: Uint8Array
        readonly contentType: string
      }) {
        if (file.bytes.length === 0) return yield* new InvalidUpload({ message: "The file is empty." })
        if (file.bytes.length > MAX_UPLOAD_BYTES)
          return yield* new InvalidUpload({ message: "The file is larger than 10 MB." })
        const mediaType = sniffMediaType(file.bytes, file.contentType)
        if (!isSupportedMediaType(mediaType)) {
          return yield* new InvalidUpload({ message: `Unsupported file type ${mediaType}; send a PDF, JPG or PNG.` })
        }
        const stored = yield* storage
          .put(file.bytes, mediaType)
          .pipe(Effect.mapError((e) => new InvalidUpload({ message: e.message })))
        const result = yield* repo.insert({
          sha256: stored.sha256,
          fileName: file.name,
          mediaType,
          storagePath: stored.path
        })
        if (!result.duplicate) {
          const span = yield* Effect.option(Effect.currentSpan)
          if (Option.isSome(span)) {
            yield* repo.patch(result.id, { trace_id: span.value.traceId, span_id: span.value.spanId })
          }
          yield* repo.addEvent(result.id, {
            kind: "received",
            title: `Received ${file.name}`,
            detail: `${mediaType}, ${(file.bytes.length / 1024).toFixed(0)} KB, SHA-256 ${stored.sha256.slice(0, 12)}…`,
            dedupeKey: `${result.id}:received`
          })
          yield* start(result.id)
        }
        return result
      })

      const decide = Effect.fn("ClaimService.decide")(function* (id: string, req: DecideRequest) {
        const row = yield* repo.find(id)
        if (!row) return yield* new ClaimNotFound({ id })
        const wait = row.pending_wait
        if (wait === null || !waitingStates.includes(row.state as ClaimState)) {
          return yield* new ActionNotAllowed({ message: "This claim is not waiting for a decision." })
        }
        if (req.actor === "system") return yield* new ActionNotAllowed({ message: "Decisions need a person." })
        const reason = req.reason?.trim() ?? ""
        if (req.action !== "approve" && reason === "") {
          return yield* new ActionNotAllowed({
            message: req.action === "reject" ? "A rejection needs a reason." : "Say what information is needed."
          })
        }
        if (row.state === "waiting_second_approval") {
          if (roleOf(req.actor) !== "manager") {
            return yield* new ActionNotAllowed({ message: "The second approval needs a warranty manager." })
          }
          if (req.actor === row.first_approval_by) {
            return yield* new ActionNotAllowed({
              message: "Four-eyes: the second approval must come from a different person than the first."
            })
          }
        }
        const inserted = yield* sql<{ id: string }>`
          INSERT INTO review_decisions (claim_id, wait, action, actor, reason)
          VALUES (${id}, ${wait}, ${req.action}, ${req.actor}, ${reason || null})
          ON CONFLICT (claim_id, wait) DO NOTHING RETURNING id`.pipe(Effect.orDie)
        if (inserted.length === 0) return yield* new ActionNotAllowed({ message: "Someone already decided this step." })
        const verb =
          req.action === "approve"
            ? row.state === "waiting_second_approval"
              ? "gave the second approval"
              : "approved"
            : req.action === "reject"
              ? "rejected"
              : "requested information"
        yield* repo.addEvent(id, {
          kind: "human_action",
          title: `${displayName(req.actor)} ${verb}`,
          detail: reason,
          actor: req.actor,
          dedupeKey: `${id}:decision:${wait}`
        })
        yield* repo.patch(id, {
          state: "finalising",
          pending_wait: null,
          next_deadline: null,
          next_deadline_kind: null
        })
        const deferred = decisionDeferred(wait)
        const executionId = yield* ClaimWorkflow.executionId({ claimId: id })
        const token = DurableDeferred.tokenFromExecutionId(deferred, { workflow: ClaimWorkflow, executionId })
        yield* DurableDeferred.succeed(deferred, {
          token,
          value: { action: req.action, actor: req.actor, reason: reason || null, at: new Date().toISOString() }
        }).pipe(Effect.provideService(WorkflowEngine.WorkflowEngine, engine))
        return yield* get(id)
      })

      const editable = (row: { state: string; extraction: unknown }) =>
        row.extraction !== null && waitingStates.includes(row.state as ClaimState)

      const refreshRulesAndDecision = (id: string) =>
        Effect.gen(function* () {
          yield* pipeline.validate(id)
          yield* pipeline.decide(id)
          // validate() moved the state to "validating"; put the waiting state back.
          const row = yield* repo.find(id)
          if (row?.pending_wait) {
            const state: ClaimState = row.pending_wait.startsWith("second/")
              ? "waiting_second_approval"
              : row.pending_wait === "review/1"
                ? "waiting_review"
                : "waiting_info"
            yield* repo.patch(id, { state })
          }
        }).pipe(Effect.mapError((e) => new ActionNotAllowed({ message: e.message })))

      const correct = Effect.fn("ClaimService.correct")(function* (
        id: string,
        req: { readonly actor: UserId; readonly path: string; readonly value: string | number | null }
      ) {
        const row = yield* repo.find(id)
        if (!row) return yield* new ClaimNotFound({ id })
        if (!editable(row))
          return yield* new ActionNotAllowed({
            message: "Fields can only be corrected while the claim waits for review."
          })
        const extraction = row.extraction as Extraction
        const before = getFieldValue(extraction.values, req.path)
        const values = setFieldValue(extraction.values, req.path, req.value)
        const after = getFieldValue(values, req.path)
        const relocated = yield* pipeline
          .relocate(id, values, [])
          .pipe(Effect.mapError((e) => new ActionNotAllowed({ message: e.message })))
        // A human-confirmed value is certain; keep the newly located source if any.
        const evidence = { ...relocated.evidence }
        if (after !== null) evidence[req.path] = { confidence: 1, source: relocated.evidence[req.path]?.source ?? null }
        yield* repo.patch(id, { extraction: { ...relocated, evidence } })
        yield* repo.addCorrection(id, { actor: req.actor, path: req.path, before, after })
        yield* repo.addEvent(id, {
          kind: "correction",
          title: `${displayName(req.actor)} corrected ${req.path}`,
          detail: `${before ?? "(empty)"} → ${after ?? "(empty)"}`,
          actor: req.actor
        })
        yield* refreshRulesAndDecision(id)
        return yield* get(id)
      })

      const revalidate = Effect.fn("ClaimService.revalidate")(function* (id: string, actor: UserId) {
        const row = yield* repo.find(id)
        if (!row) return yield* new ClaimNotFound({ id })
        if (!editable(row))
          return yield* new ActionNotAllowed({ message: "Only claims waiting for review can be re-validated." })
        yield* refreshRulesAndDecision(id)
        yield* repo.addEvent(id, { kind: "human_action", title: `${displayName(actor)} re-ran validation`, actor })
        return yield* get(id)
      })

      const recover = Effect.gen(function* () {
        const rows = yield* sql<{ id: string }>`SELECT id FROM claims WHERE state = 'received'`.pipe(Effect.orDie)
        yield* Effect.forEach(rows, (r) => start(r.id), { discard: true })
        return rows.length
      })

      return ClaimService.of({
        upload,
        list: (state) => repo.list(state),
        get,
        decide,
        correct,
        revalidate,
        recover
      })
    })
  )
}

export const currentTraceId = Effect.map(
  Effect.option(Effect.currentSpan),
  Option.map((s: Tracer.Span) => s.traceId)
)
export type { ClaimId }
