/**
 * What the API does with claims: accept uploads and start their workflow,
 * apply reviewer actions (with the business checks the workflow engine
 * doesn't know about: who may decide, four-eyes, one decision per wait),
 * corrections and re-validation.
 */

import { execFile } from "node:child_process"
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
  fieldPaths,
  getFieldValue,
  InvalidUpload,
  type ReviewAction,
  roleOf,
  setFieldValue,
  type UploadResult,
  type UserId
} from "@claim-intake/domain"
import { Context, Effect, Layer, Option, type Tracer } from "effect"
import { SqlClient } from "effect/sql"
import { DurableDeferred, WorkflowEngine } from "effect/workflow"
import { AppConfig } from "../config/AppConfig.ts"
import { isSupportedMediaType, MAX_PAGES, parsePdfInfoPages } from "../document/Prepare.ts"
import { Storage } from "../storage/Storage.ts"
import { ClaimWorkflow, decisionDeferred } from "../workflow/ClaimWorkflow.ts"
import { ClaimRepo, pgTime } from "./ClaimRepo.ts"
import { Pipeline } from "./Pipeline.ts"

const waitingStates: ReadonlyArray<ClaimState> = ["waiting_review", "waiting_second_approval", "waiting_info"]

/** The media type from the file's magic bytes; the declared type is never trusted. */
export const sniffMediaType = (bytes: Uint8Array): string | undefined => {
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "application/pdf"
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return "image/png"
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  return undefined
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

/** Page count via `pdfinfo` on stdin; `null` when it can't tell (the workflow checks again). */
const pdfPageCount = (bytes: Uint8Array) =>
  Effect.callback<number | null>((resume) => {
    const child = execFile("pdfinfo", ["-"], { timeout: 10_000 }, (error, stdout) =>
      resume(Effect.succeed(error ? null : parsePdfInfoPages(stdout)))
    )
    child.stdin?.on("error", () => undefined)
    child.stdin?.end(Buffer.from(bytes))
  })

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
        const mediaType = sniffMediaType(file.bytes)
        if (mediaType === undefined || !isSupportedMediaType(mediaType)) {
          return yield* new InvalidUpload({ message: "Unsupported file type; send a PDF, JPG or PNG." })
        }
        if (mediaType === "application/pdf") {
          const pages = yield* pdfPageCount(file.bytes)
          if (pages !== null && pages > MAX_PAGES) {
            return yield* new InvalidUpload({
              message: `The PDF has ${pages} pages; at most ${MAX_PAGES} are accepted.`
            })
          }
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

      const complete = (
        id: string,
        wait: string,
        d: { action: ReviewAction; actor: UserId; reason: string | null; at?: string }
      ) =>
        Effect.gen(function* () {
          const deferred = decisionDeferred(wait)
          const executionId = yield* ClaimWorkflow.executionId({ claimId: id })
          const token = DurableDeferred.tokenFromExecutionId(deferred, { workflow: ClaimWorkflow, executionId })
          yield* DurableDeferred.succeed(deferred, {
            token,
            value: { action: d.action, actor: d.actor, reason: d.reason, at: d.at ?? new Date().toISOString() }
          }).pipe(Effect.provideService(WorkflowEngine.WorkflowEngine, engine))
        })

      /** Re-delivers a recorded decision for the claim's current wait, if there is one. */
      const redrive = (id: string) =>
        Effect.gen(function* () {
          const rows = yield* sql<{
            wait: string
            action: ReviewAction
            actor: UserId
            reason: string | null
            at: string
          }>`
            SELECT d.wait, d.action, d.actor, d.reason, d.at::text AS at FROM review_decisions d
            JOIN claims c ON c.id = d.claim_id AND c.pending_wait = d.wait
            WHERE d.claim_id = ${id}`.pipe(Effect.orDie)
          for (const r of rows) yield* complete(id, r.wait, { ...r, at: pgTime(r.at) })
          return rows.length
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
        // Four-eyes: every decision in the second step (approve, reject or
        // request info) belongs to a manager other than the first approver.
        if (row.state === "waiting_second_approval") {
          if (roleOf(req.actor) !== "manager") {
            return yield* new ActionNotAllowed({ message: "The second approval step needs a warranty manager." })
          }
          if (req.actor === row.first_approval_by) {
            return yield* new ActionNotAllowed({
              message: "Four-eyes: the second step must be decided by a different person than the first approver."
            })
          }
        }
        const inserted = yield* sql<{ id: string }>`
          INSERT INTO review_decisions (claim_id, wait, action, actor, reason)
          VALUES (${id}, ${wait}, ${req.action}, ${req.actor}, ${reason || null})
          ON CONFLICT (claim_id, wait) DO NOTHING RETURNING id`.pipe(Effect.orDie)
        if (inserted.length === 0) {
          // A decision is recorded but may not have reached the workflow (crash
          // in between): deliver it again. Completing a deferred is idempotent.
          yield* redrive(id)
          return yield* new ActionNotAllowed({ message: "Someone already decided this step." })
        }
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
        // Deliver to the workflow before changing what the UI shows: if the
        // process dies here, `recover` delivers the recorded decision again.
        yield* complete(id, wait, { action: req.action, actor: req.actor, reason: reason || null })
        // The workflow takes it from here and sets the next state itself
        // (second approval, waiting for information, or closed). Mark the
        // decision as being processed, but only if the workflow hasn't
        // already opened its next wait: never clear a newer wait.
        yield* sql`
          UPDATE claims SET state = 'finalising', pending_wait = NULL, next_deadline = NULL,
            next_deadline_kind = NULL, updated_at = now()
          WHERE id = ${id} AND pending_wait = ${wait}`.pipe(Effect.orDie)
        return yield* get(id)
      })

      // Not while waiting for the second approval: both approvers must see
      // the same data (four-eyes). Request information to change it.
      const editable = (row: { state: string; extraction: unknown }) =>
        row.extraction !== null && (row.state === "waiting_review" || row.state === "waiting_info")

      const refreshRulesAndDecision = (id: string) =>
        Effect.gen(function* () {
          // Re-validation of a waiting claim never touches its state.
          yield* pipeline.validate(id, { keepState: true })
          yield* pipeline.decide(id)
        }).pipe(Effect.mapError((e) => new ActionNotAllowed({ message: e.message })))

      const correct = Effect.fn("ClaimService.correct")(function* (
        id: string,
        req: { readonly actor: UserId; readonly path: string; readonly value: string | number | null }
      ) {
        const row = yield* repo.find(id)
        if (!row) return yield* new ClaimNotFound({ id })
        if (req.actor === "system") return yield* new ActionNotAllowed({ message: "Corrections need a person." })
        if (!editable(row))
          return yield* new ActionNotAllowed({
            message: "Fields can only be corrected while the claim waits for review (not during the second approval)."
          })
        const extraction = row.extraction as Extraction
        // Only existing field paths: a scalar field or an existing part line.
        if (!(fieldPaths(extraction.values) as ReadonlyArray<string>).includes(req.path)) {
          return yield* new ActionNotAllowed({ message: `Unknown field ${req.path}.` })
        }
        const before = getFieldValue(extraction.values, req.path)
        const values = setFieldValue(extraction.values, req.path, req.value)
        const after = getFieldValue(values, req.path)
        const relocated = yield* pipeline
          .relocate(id, values, [])
          .pipe(Effect.mapError((e) => new ActionNotAllowed({ message: e.message })))
        // Only the corrected field changes: other fields keep their evidence
        // (including earlier human confirmations and the model's doubts). A
        // human-confirmed value is certain; keep its newly located source.
        const evidence = { ...extraction.evidence }
        if (after === null) delete evidence[req.path]
        else evidence[req.path] = { confidence: 1, source: relocated.evidence[req.path]?.source ?? null }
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
        if (actor === "system") return yield* new ActionNotAllowed({ message: "Re-validation needs a person." })
        if (!editable(row))
          return yield* new ActionNotAllowed({ message: "Only claims waiting for review can be re-validated." })
        yield* refreshRulesAndDecision(id)
        yield* repo.addEvent(id, { kind: "human_action", title: `${displayName(actor)} re-ran validation`, actor })
        return yield* get(id)
      })

      const recover = Effect.gen(function* () {
        const rows = yield* sql<{ id: string }>`SELECT id FROM claims WHERE state = 'received'`.pipe(Effect.orDie)
        yield* Effect.forEach(rows, (r) => start(r.id), { discard: true })
        const stuck = yield* sql<{ id: string }>`
          SELECT c.id FROM claims c JOIN review_decisions d ON d.claim_id = c.id AND d.wait = c.pending_wait`.pipe(
          Effect.orDie
        )
        yield* Effect.forEach(stuck, (r) => redrive(r.id), { discard: true })
        return rows.length + stuck.length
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
