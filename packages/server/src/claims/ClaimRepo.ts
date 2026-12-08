/**
 * Claims persistence: the claim row, its audit timeline, corrections and AI
 * call log. Timeline writes take a dedupe key so a replayed workflow step
 * never writes the same event twice.
 */

import { randomUUID } from "node:crypto"
import {
  type AiCallInfo,
  type ClaimDetail,
  ClaimId,
  type ClaimState,
  type ClaimSummary,
  type Classification,
  type Correction,
  type Decision,
  type Extraction,
  type FinalOutcome,
  type PageInfo,
  type RuleResult,
  type TimelineEvent,
  type TimelineKind,
  type UserId
} from "@claim-intake/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"

export class ClaimRow extends Schema.Class<ClaimRow>("ClaimRow")({
  id: Schema.String,
  sha256: Schema.String,
  file_name: Schema.String,
  media_type: Schema.String,
  storage_path: Schema.String,
  received_at: Schema.String,
  state: Schema.String,
  reminded: Schema.Boolean,
  escalated: Schema.Boolean,
  stale: Schema.Boolean,
  assignee: Schema.NullOr(Schema.String),
  waiting_since: Schema.NullOr(Schema.String),
  next_deadline: Schema.NullOr(Schema.String),
  next_deadline_kind: Schema.NullOr(Schema.String),
  review_round: Schema.Number,
  pages: Schema.Unknown,
  ocr: Schema.Unknown,
  classification: Schema.Unknown,
  extraction: Schema.Unknown,
  rules: Schema.Unknown,
  decision: Schema.Unknown,
  first_approval_by: Schema.NullOr(Schema.String),
  final_outcome: Schema.NullOr(Schema.String),
  close_reason: Schema.NullOr(Schema.String),
  crm_case_id: Schema.NullOr(Schema.String),
  trace_id: Schema.NullOr(Schema.String),
  span_id: Schema.NullOr(Schema.String),
  pending_wait: Schema.NullOr(Schema.String)
}) {}

/** Columns a workflow step may update. JSON columns take plain values. */
export interface ClaimPatch {
  readonly state?: ClaimState
  readonly reminded?: boolean
  readonly escalated?: boolean
  readonly stale?: boolean
  readonly assignee?: UserId | null
  readonly waiting_since?: string | null
  readonly next_deadline?: string | null
  readonly next_deadline_kind?: "reminder" | "escalation" | "stale" | null
  readonly review_round?: number
  readonly pages?: ReadonlyArray<PageInfo>
  readonly ocr?: unknown
  readonly classification?: Classification | null
  readonly extraction?: Extraction | null
  readonly rules?: ReadonlyArray<RuleResult>
  readonly decision?: Decision | null
  readonly first_approval_by?: UserId | null
  readonly final_outcome?: FinalOutcome | null
  readonly close_reason?: string | null
  readonly crm_case_id?: string | null
  readonly trace_id?: string | null
  readonly span_id?: string | null
  /** The durable wait a human decision currently completes, e.g. "review/1" or "second/1". */
  readonly pending_wait?: string | null
}

const jsonColumns = new Set(["pages", "ocr", "classification", "extraction", "rules", "decision"])

export interface NewEvent {
  readonly kind: TimelineKind
  readonly title: string
  readonly detail?: string
  readonly actor?: UserId | null
  readonly ai?: AiCallInfo | null
  /** Unique key; a second write with the same key is ignored. */
  readonly dedupeKey?: string
}

const parseJson = <A>(v: unknown): A => (typeof v === "string" ? (JSON.parse(v) as A) : (v as A))
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v))
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v))

export const toSummary = (row: ClaimRow): ClaimSummary => {
  const extraction = parseJson<Extraction | null>(row.extraction)
  const decision = parseJson<Decision | null>(row.decision)
  return {
    id: ClaimId.make(row.id),
    receivedAt: iso(row.received_at),
    fileName: row.file_name,
    submitterName: extraction?.values.submitterName ?? null,
    brand: extraction?.values.brand ?? null,
    model: extraction?.values.model ?? null,
    totalAmount: extraction?.values.totalAmount ?? null,
    decision: decision?.outcome ?? null,
    state: row.state as ClaimState,
    flags: { reminded: row.reminded, escalated: row.escalated, stale: row.stale },
    waitingSince: isoOrNull(row.waiting_since),
    nextDeadline: isoOrNull(row.next_deadline),
    nextDeadlineKind: row.next_deadline_kind as ClaimSummary["nextDeadlineKind"],
    assignee: row.assignee as UserId | null,
    finalOutcome: row.final_outcome as FinalOutcome | null
  }
}

export class ClaimRepo extends Context.Service<
  ClaimRepo,
  {
    /** Inserts a received claim, or returns the existing one for the same SHA-256. */
    insert(input: {
      readonly sha256: string
      readonly fileName: string
      readonly mediaType: string
      readonly storagePath: string
    }): Effect.Effect<{ readonly id: ClaimId; readonly duplicate: boolean }>
    find(id: string): Effect.Effect<ClaimRow | undefined>
    list(state?: ClaimState): Effect.Effect<ReadonlyArray<ClaimSummary>>
    detail(id: string, langfuseHost: string): Effect.Effect<ClaimDetail | undefined>
    patch(id: string, patch: ClaimPatch): Effect.Effect<void>
    addEvent(id: string, event: NewEvent): Effect.Effect<void>
    addCorrection(id: string, c: Omit<Correction, "at">): Effect.Effect<void>
    recordAiCall(id: string, step: string, ai: AiCallInfo): Effect.Effect<void>
    /** Claims still being processed or waiting, for recovery after a restart. */
    unfinished: Effect.Effect<ReadonlyArray<string>>
  }
>()("claim-intake/claims/ClaimRepo") {
  static readonly layer = Layer.effect(
    ClaimRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const decodeRow = Schema.decodeUnknownSync(ClaimRow)
      const columns = sql.unsafe(
        "id, sha256, file_name, media_type, storage_path, received_at::text AS received_at, state, reminded, escalated, stale, assignee, waiting_since::text AS waiting_since, next_deadline::text AS next_deadline, next_deadline_kind, review_round, pages, ocr, classification, extraction, rules, decision, first_approval_by, final_outcome, close_reason, crm_case_id, trace_id, span_id, pending_wait"
      )
      const selectRow = (id: string) =>
        sql`SELECT ${columns} FROM claims WHERE id = ${id}`.pipe(
          Effect.map((rows) => (rows[0] ? decodeRow(normaliseTimes(rows[0])) : undefined))
        )

      const insert: ClaimRepo["Service"]["insert"] = (input) =>
        Effect.gen(function* () {
          const id = randomUUID()
          const inserted = yield* sql<{ id: string }>`
            INSERT INTO claims (id, sha256, file_name, media_type, storage_path, state)
            VALUES (${id}, ${input.sha256}, ${input.fileName}, ${input.mediaType}, ${input.storagePath}, 'received')
            ON CONFLICT (sha256) DO NOTHING RETURNING id`
          if (inserted.length > 0) return { id: ClaimId.make(id), duplicate: false }
          const existing = yield* sql<{ id: string }>`SELECT id FROM claims WHERE sha256 = ${input.sha256}`
          return { id: ClaimId.make(existing[0]!.id), duplicate: true }
        }).pipe(Effect.orDie, Effect.withSpan("ClaimRepo.insert"))

      const find = (id: string) => selectRow(id).pipe(Effect.orDie)

      const list = (state?: ClaimState) =>
        Effect.gen(function* () {
          const rows = yield* state === undefined
            ? sql`SELECT ${columns} FROM claims ORDER BY claims.received_at DESC LIMIT 500`
            : sql`SELECT ${columns} FROM claims WHERE state = ${state} ORDER BY claims.received_at DESC LIMIT 500`
          return rows.map((r) => toSummary(decodeRow(normaliseTimes(r))))
        }).pipe(Effect.orDie)

      const detail = (id: string, langfuseHost: string) =>
        Effect.gen(function* () {
          const row = yield* selectRow(id)
          if (!row) return undefined
          const events = yield* sql<{
            id: string
            at: string
            kind: string
            title: string
            detail: string
            actor: string | null
            ai: unknown
          }>`SELECT id, at::text AS at, kind, title, detail, actor, ai FROM claim_events WHERE claim_id = ${id} ORDER BY at, id`
          const corrections = yield* sql<{
            at: string
            actor: string
            path: string
            before: unknown
            after: unknown
          }>`SELECT at::text AS at, actor, path, before, after FROM corrections WHERE claim_id = ${id} ORDER BY id`
          const cost = yield* sql<{
            total: string | null
          }>`SELECT sum(cost_usd)::text AS total FROM ai_calls WHERE claim_id = ${id}`
          const timeline: Array<TimelineEvent> = events.map((e) => ({
            id: Number(e.id),
            at: pgTime(e.at),
            kind: e.kind as TimelineKind,
            title: e.title,
            detail: e.detail,
            actor: e.actor as UserId | null,
            ai: parseJson<AiCallInfo | null>(e.ai)
          }))
          return {
            summary: toSummary(row),
            mediaType: row.media_type,
            sha256: row.sha256,
            pages: parseJson<ReadonlyArray<PageInfo>>(row.pages) ?? [],
            classification: parseJson<Classification | null>(row.classification),
            extraction: parseJson<Extraction | null>(row.extraction),
            rules: parseJson<ReadonlyArray<RuleResult>>(row.rules) ?? [],
            decision: parseJson<Decision | null>(row.decision),
            firstApprovalBy: row.first_approval_by as UserId | null,
            closeReason: row.close_reason,
            crmCaseId: row.crm_case_id,
            corrections: corrections.map((c) => ({
              at: pgTime(c.at),
              actor: c.actor as UserId,
              path: c.path,
              before: parseJson<string | number | null>(c.before),
              after: parseJson<string | number | null>(c.after)
            })),
            timeline,
            traceUrl: row.trace_id ? `${langfuseHost}/project/claim-intake/traces/${row.trace_id}` : null,
            totalCostUsd: Number(cost[0]?.total ?? 0)
          } satisfies ClaimDetail
        }).pipe(Effect.orDie)

      const patch = (id: string, p: ClaimPatch) =>
        Effect.gen(function* () {
          const entries = Object.entries(p).filter(([, v]) => v !== undefined)
          if (entries.length === 0) return
          const record: Record<string, unknown> = { updated_at: new Date() }
          for (const [k, v] of entries) record[k] = jsonColumns.has(k) && v !== null ? JSON.stringify(v) : v
          yield* sql`UPDATE claims SET ${sql.update(record)} WHERE id = ${id}`
        }).pipe(Effect.orDie)

      const addEvent = (id: string, e: NewEvent) =>
        sql`INSERT INTO claim_events (claim_id, kind, title, detail, actor, ai, dedupe_key)
            VALUES (${id}, ${e.kind}, ${e.title}, ${e.detail ?? ""}, ${e.actor ?? null},
                    ${e.ai ? JSON.stringify(e.ai) : null}::jsonb, ${e.dedupeKey ?? null})
            ON CONFLICT (dedupe_key) DO NOTHING`.pipe(Effect.asVoid, Effect.orDie)

      const addCorrection = (id: string, c: Omit<Correction, "at">) =>
        sql`INSERT INTO corrections (claim_id, actor, path, before, after)
            VALUES (${id}, ${c.actor}, ${c.path}, ${JSON.stringify(c.before)}::jsonb, ${JSON.stringify(c.after)}::jsonb)`.pipe(
          Effect.asVoid,
          Effect.orDie
        )

      const recordAiCall = (id: string, step: string, ai: AiCallInfo) =>
        sql`INSERT INTO ai_calls (claim_id, step, model, prompt_version, input_tokens, output_tokens, cost_usd, latency_ms, mode)
            VALUES (${id}, ${step}, ${ai.model}, ${ai.promptVersion}, ${ai.inputTokens}, ${ai.outputTokens}, ${ai.costUsd}, ${Math.round(ai.latencyMs)}, ${ai.mode})`.pipe(
          Effect.asVoid,
          Effect.orDie
        )

      const unfinished = sql<{ id: string }>`SELECT id FROM claims WHERE state NOT IN ('closed', 'failed')`.pipe(
        Effect.map((rows) => rows.map((r) => r.id)),
        Effect.orDie
      )

      return ClaimRepo.of({ insert, find, list, detail, patch, addEvent, addCorrection, recordAiCall, unfinished })
    })
  )
}

/** Postgres `timestamptz::text` ("2026-12-08 03:30:00.123+01") → ISO 8601. */
export const pgTime = (v: string): string => {
  const d = new Date(v.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"))
  return Number.isNaN(d.getTime()) ? v : d.toISOString()
}

const normaliseTimes = (row: Record<string, unknown>) => ({
  ...row,
  received_at: pgTime(String(row.received_at)),
  waiting_since: row.waiting_since === null ? null : pgTime(String(row.waiting_since)),
  next_deadline: row.next_deadline === null ? null : pgTime(String(row.next_deadline))
})
