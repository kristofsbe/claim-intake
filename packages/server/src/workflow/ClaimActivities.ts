/**
 * The bodies of the workflow's activities. Each one is idempotent: it may run
 * again after a crash (activities are at-least-once), so every write either
 * converges (a patch to the same values), is deduplicated (timeline dedupe
 * keys, `crm_cases` keyed by claim id) or goes through the email outbox.
 */

import { readFile } from "node:fs/promises"
import {
  type Decision,
  defaultPolicy,
  displayName,
  type Extraction,
  findAsset,
  type Language,
  requiresSecondApproval,
  roleOf,
  type UserId
} from "@claim-intake/domain"
import { Context, Effect, Layer, Schedule, Schema } from "effect"
import { ClaimRepo } from "../claims/ClaimRepo.ts"
import { AppConfig } from "../config/AppConfig.ts"
import { pauseBeforeNotify } from "../config/TestHooks.ts"
import { Crm } from "../crm/Crm.ts"
import { isValidEmail } from "../mail/Mailer.ts"
import { Outbox } from "../mail/Outbox.ts"
import { escalationMail, reminderMail, submitterMail, teamAddresses } from "../mail/Templates.ts"
import { ReferenceData } from "../registry/ReferenceData.ts"

export class ActivityFailed extends Schema.TaggedError<ActivityFailed>()("ActivityFailed", {
  step: Schema.String,
  message: Schema.String
}) {}

export type WaitKind = "review" | "second" | "info"
export type FinalOutcome = "approved" | "rejected"

/** Short outages (SMTP, CRM) are retried in place: 5 attempts over about half a minute. */
const transientRetry = Schedule.exponential("1 second").pipe(Schedule.upTo({ times: 4 }))

const reference = (claimId: string) => `CLM-${claimId.slice(0, 8).toUpperCase()}`

const humanDuration = (ms: number) => {
  const s = Math.round(ms / 1000)
  if (s < 120) return `${s} seconds`
  const m = Math.round(s / 60)
  if (m < 120) return `${m} minutes`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`
}

export class ClaimActivities extends Context.Service<
  ClaimActivities,
  {
    /** The upload request's trace, so every step's spans join one Langfuse trace. */
    traceContext(claimId: string): Effect.Effect<{ readonly traceId: string; readonly spanId: string } | null>
    recordDecision(claimId: string, decision: Decision): Effect.Effect<void>
    startWait(claimId: string, wait: string, kind: WaitKind): Effect.Effect<void>
    remind(claimId: string, wait: string): Effect.Effect<void, ActivityFailed>
    escalate(claimId: string, wait: string): Effect.Effect<void, ActivityFailed>
    markStale(claimId: string, wait: string): Effect.Effect<void>
    needsSecondApproval(claimId: string): Effect.Effect<boolean>
    recordFirstApproval(claimId: string, actor: UserId): Effect.Effect<void>
    clearFirstApproval(claimId: string): Effect.Effect<void>
    requestInfo(claimId: string, wait: string, message: string): Effect.Effect<void, ActivityFailed>
    createCrmCase(claimId: string, outcome: FinalOutcome, reason: string | null): Effect.Effect<string, ActivityFailed>
    notifySubmitter(claimId: string, outcome: FinalOutcome, reason: string | null): Effect.Effect<void, ActivityFailed>
    close(
      claimId: string,
      outcome: FinalOutcome | "not_a_claim",
      reason: string | null,
      actor: UserId
    ): Effect.Effect<void>
    fail(claimId: string, step: string, message: string): Effect.Effect<void>
  }
>()("claim-intake/workflow/ClaimActivities") {
  static readonly layer = Layer.effect(
    ClaimActivities,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const repo = yield* ClaimRepo
      const crm = yield* Crm
      const outbox = yield* Outbox
      const refData = yield* ReferenceData
      const timers = config.timers

      const load = (claimId: string) =>
        repo
          .find(claimId)
          .pipe(Effect.flatMap((row) => (row ? Effect.succeed(row) : Effect.die(`claim ${claimId} not found`))))

      const claimUrl = (claimId: string) => `${config.publicUrl}/claims/${claimId}`

      /** Where to email the submitter: the address on the document, else the registered customer. */
      const submitter = (claimId: string) =>
        Effect.gen(function* () {
          const row = yield* load(claimId)
          const values = (row.extraction as Extraction | null)?.values
          const registry = yield* refData.registry
          const asset = findAsset(registry, values?.serialNumber ?? null)
          const site = asset ? registry.sites.find((s) => s.id === asset.site_id) : undefined
          const customer = site ? registry.customers.find((c) => c.id === site.customer_id) : undefined
          // The extracted address is untrusted text: use it only if it is one
          // well-formed address, otherwise the registered customer's.
          const extracted = values?.submitterEmail?.trim() ?? null
          const email =
            extracted !== null && isValidEmail(extracted)
              ? extracted
              : customer?.email && isValidEmail(customer.email)
                ? customer.email
                : null
          const name = values?.submitterName ?? customer?.name ?? null
          const language: Language = values?.submitterLanguage ?? customer?.language ?? "nl"
          return { row, values, email, name, language }
        })

      const recordDecision = (claimId: string, decision: Decision) =>
        repo.addEvent(claimId, {
          kind: "decision",
          title:
            decision.outcome === "auto_approve"
              ? "Auto-approved"
              : decision.outcome === "suggest_reject"
                ? "Suggested rejection: needs a human"
                : "Needs review",
          detail:
            decision.reasons.map((r) => r.message).join(" · ") ||
            "All rules pass, confident extraction, within the auto-approval limit.",
          actor: "system",
          dedupeKey: `${claimId}:decision`
        })

      const startWait = (claimId: string, wait: string, kind: WaitKind) =>
        Effect.gen(function* () {
          const now = new Date()
          const row = yield* load(claimId)
          // The second approval goes to a manager who didn't give the first.
          const assignee: UserId =
            kind === "second" ? (row.first_approval_by === "mathieu" ? "sofie" : "mathieu") : "hanne"
          yield* repo.patch(claimId, {
            state: kind === "second" ? "waiting_second_approval" : kind === "info" ? "waiting_info" : "waiting_review",
            pending_wait: wait,
            waiting_since: now.toISOString(),
            next_deadline: new Date(now.getTime() + timers.reminderMs).toISOString(),
            next_deadline_kind: "reminder",
            assignee,
            reminded: false,
            escalated: false,
            stale: false
          })
          yield* repo.addEvent(claimId, {
            kind: "wait_started",
            title:
              kind === "second"
                ? "Waiting for a manager's second approval"
                : kind === "info"
                  ? "Waiting for the submitter's information, then review"
                  : "Waiting for review",
            detail: `Assigned to ${displayName(assignee)} (${roleOf(assignee)}). Reminder after ${humanDuration(timers.reminderMs)}, escalation after ${humanDuration(timers.escalationMs)}, stale after ${humanDuration(timers.staleMs)}.`,
            actor: "system",
            dedupeKey: `${claimId}:wait:${wait}`
          })
        })

      const sinceWaiting = (row: { waiting_since: string | null }, offsetMs: number) =>
        new Date(new Date(row.waiting_since ?? Date.now()).getTime() + offsetMs).toISOString()

      const remind = (claimId: string, wait: string) =>
        Effect.gen(function* () {
          const row = yield* load(claimId)
          const assignee = (row.assignee ?? "hanne") as Exclude<UserId, "system">
          const to = teamAddresses[assignee]
          const mail = reminderMail(
            displayName(assignee),
            reference(claimId),
            humanDuration(timers.reminderMs),
            claimUrl(claimId)
          )
          // A failed reminder email must not end the review: record it and go on.
          yield* outbox.send({ claimId, kind: `reminder:${wait}`, to, ...mail, language: "en" }).pipe(
            Effect.retry(transientRetry),
            Effect.catch((e) =>
              repo.addEvent(claimId, {
                kind: "error",
                title: "Reminder email failed",
                detail: e.message,
                dedupeKey: `${claimId}:remind-failed:${wait}`
              })
            )
          )
          yield* repo.patch(claimId, {
            reminded: true,
            next_deadline: sinceWaiting(row, timers.escalationMs),
            next_deadline_kind: "escalation"
          })
          yield* repo.addEvent(claimId, {
            kind: "reminder_sent",
            title: `Reminder sent to ${displayName(assignee)}`,
            detail: `Waiting ${humanDuration(timers.reminderMs)} without a decision.`,
            actor: "system",
            dedupeKey: `${claimId}:remind:${wait}`
          })
        })

      const escalate = (claimId: string, wait: string) =>
        Effect.gen(function* () {
          const row = yield* load(claimId)
          // A review escalates to the warranty manager. A second-approval wait
          // is already with the one manager who may decide; it gets flagged.
          const target = (wait.startsWith("second/") ? (row.assignee ?? "mathieu") : "mathieu") as Exclude<
            UserId,
            "system"
          >
          const mail = escalationMail(
            displayName(target),
            reference(claimId),
            humanDuration(timers.escalationMs),
            claimUrl(claimId)
          )
          yield* outbox
            .send({ claimId, kind: `escalation:${wait}`, to: teamAddresses[target], ...mail, language: "en" })
            .pipe(
              Effect.retry(transientRetry),
              Effect.catch((e) =>
                repo.addEvent(claimId, {
                  kind: "error",
                  title: "Escalation email failed",
                  detail: e.message,
                  dedupeKey: `${claimId}:escalate-failed:${wait}`
                })
              )
            )
          yield* repo.patch(claimId, {
            escalated: true,
            assignee: target,
            next_deadline: sinceWaiting(row, timers.staleMs),
            next_deadline_kind: "stale"
          })
          yield* repo.addEvent(claimId, {
            kind: "escalated",
            title: `Escalated to ${displayName(target)} (warranty manager)`,
            detail: `No decision after ${humanDuration(timers.escalationMs)}; reassigned and flagged.`,
            actor: "system",
            dedupeKey: `${claimId}:escalate:${wait}`
          })
        })

      const markStale = (claimId: string, wait: string) =>
        Effect.gen(function* () {
          yield* repo.patch(claimId, { stale: true, next_deadline: null, next_deadline_kind: null })
          yield* repo.addEvent(claimId, {
            kind: "stale",
            title: "Marked stale",
            detail: `No decision after ${humanDuration(timers.staleMs)}. Nothing is decided automatically; the claim keeps waiting.`,
            actor: "system",
            dedupeKey: `${claimId}:stale:${wait}`
          })
        })

      const needsSecondApproval = (claimId: string) =>
        load(claimId).pipe(
          Effect.map((row) =>
            requiresSecondApproval((row.extraction as Extraction | null)?.values.totalAmount ?? null, defaultPolicy)
          )
        )

      const recordFirstApproval = (claimId: string, actor: UserId) => repo.patch(claimId, { first_approval_by: actor })
      const clearFirstApproval = (claimId: string) => repo.patch(claimId, { first_approval_by: null })

      const requestInfo = (claimId: string, wait: string, message: string) =>
        Effect.gen(function* () {
          const s = yield* submitter(claimId)
          if (s.email === null) {
            yield* repo.addEvent(claimId, {
              kind: "error",
              title: "No email address for the submitter",
              detail: "The information request could not be emailed; contact the submitter by phone.",
              dedupeKey: `${claimId}:info:${wait}:noemail`
            })
            return
          }
          const mail = submitterMail({
            kind: "info_requested",
            language: s.language,
            name: s.name,
            reference: reference(claimId),
            serial: s.values?.serialNumber ?? null,
            reason: message,
            amount: null
          })
          const result = yield* outbox
            .send({ claimId, kind: `info:${wait}`, to: s.email, ...mail, language: s.language })
            .pipe(
              Effect.retry(transientRetry),
              Effect.mapError((e) => new ActivityFailed({ step: "request info", message: e.message }))
            )
          yield* repo.addEvent(claimId, {
            kind: "email",
            title: `Information requested from ${s.email}`,
            detail: `${mail.subject} (${s.language})${result === "confirmed_after_crash" ? " — confirmed delivered after a restart" : ""}`,
            actor: "system",
            dedupeKey: `${claimId}:email:info:${wait}`
          })
        })

      const createCrmCase = (claimId: string, outcome: FinalOutcome, reason: string | null) =>
        Effect.gen(function* () {
          const s = yield* submitter(claimId)
          const bytes = yield* Effect.tryPromise({
            try: () => readFile(s.row.storage_path).then((b) => new Uint8Array(b)),
            catch: (e) => new ActivityFailed({ step: "crm", message: String(e) })
          })
          const extraction = s.row.extraction as Extraction | null
          const ref = yield* crm
            .createCase({
              claimId,
              title: `Warranty claim ${reference(claimId)}${s.values?.serialNumber ? ` · ${s.values.serialNumber}` : ""}`,
              description: s.values?.faultDescription ?? "",
              outcome,
              customerEmail: s.email,
              amount: s.values?.totalAmount ?? null,
              serialNumber: s.values?.serialNumber ?? null,
              note: `Extraction strategy ${extraction?.strategy ?? "?"}. Decision: ${outcome}${reason ? ` (${reason})` : ""}. ${claimUrl(claimId)}`,
              attachment: { fileName: s.row.file_name, mediaType: s.row.media_type, bytes }
            })
            .pipe(
              Effect.retry(transientRetry),
              Effect.mapError((e) => new ActivityFailed({ step: "crm", message: e.message }))
            )
          yield* repo.patch(claimId, { crm_case_id: ref.caseId, state: "finalising" })
          yield* repo.addEvent(claimId, {
            kind: "crm_case",
            title: `CRM case ${ref.caseId} ${ref.created ? "created" : "already existed"}`,
            detail: `Adapter: ${ref.adapter}. Document and extraction note attached.`,
            actor: "system",
            dedupeKey: `${claimId}:crm`
          })
          return ref.caseId
        })

      const notifySubmitter = (claimId: string, outcome: FinalOutcome, reason: string | null) =>
        Effect.gen(function* () {
          yield* pauseBeforeNotify
          const s = yield* submitter(claimId)
          if (s.email === null) {
            yield* repo.addEvent(claimId, {
              kind: "error",
              title: "No email address for the submitter",
              detail: "The decision could not be emailed.",
              dedupeKey: `${claimId}:email:decision:noemail`
            })
            return
          }
          const mail = submitterMail({
            kind: outcome,
            language: s.language,
            name: s.name,
            reference: reference(claimId),
            serial: s.values?.serialNumber ?? null,
            reason,
            amount: s.values?.totalAmount ?? null
          })
          const result = yield* outbox
            .send({ claimId, kind: `decision:${outcome}`, to: s.email, ...mail, language: s.language })
            .pipe(
              Effect.retry(transientRetry),
              Effect.mapError((e) => new ActivityFailed({ step: "notify", message: e.message }))
            )
          yield* repo.addEvent(claimId, {
            kind: "email",
            title: `Emailed the submitter (${outcome})`,
            detail: `${mail.subject} → ${s.email} (${s.language})${result === "confirmed_after_crash" ? "; delivery confirmed after a restart, not re-sent" : ""}`,
            actor: "system",
            dedupeKey: `${claimId}:email:decision`
          })
        })

      const close = (claimId: string, outcome: FinalOutcome | "not_a_claim", reason: string | null, actor: UserId) =>
        Effect.gen(function* () {
          yield* repo.patch(claimId, {
            state: "closed",
            final_outcome: outcome,
            close_reason: reason,
            pending_wait: null,
            next_deadline: null,
            next_deadline_kind: null,
            waiting_since: null,
            assignee: null
          })
          yield* repo.addEvent(claimId, {
            kind: "closed",
            title:
              outcome === "approved"
                ? "Closed: approved"
                : outcome === "rejected"
                  ? "Closed: rejected"
                  : "Closed: not a claim",
            detail: reason ?? "",
            actor,
            dedupeKey: `${claimId}:closed`
          })
        })

      const fail = (claimId: string, step: string, message: string) =>
        Effect.gen(function* () {
          yield* repo.patch(claimId, {
            state: "failed",
            pending_wait: null,
            next_deadline: null,
            next_deadline_kind: null
          })
          yield* repo.addEvent(claimId, {
            kind: "error",
            title: `Failed at ${step}`,
            detail: message,
            actor: "system",
            dedupeKey: `${claimId}:failed`
          })
        })

      const traceContext = (claimId: string) =>
        load(claimId).pipe(
          Effect.map((row) => (row.trace_id && row.span_id ? { traceId: row.trace_id, spanId: row.span_id } : null))
        )

      return ClaimActivities.of({
        traceContext,
        recordDecision,
        startWait,
        remind,
        escalate,
        markStale,
        needsSecondApproval,
        recordFirstApproval,
        clearFirstApproval,
        requestInfo,
        createCrmCase,
        notifySubmitter,
        close,
        fail
      })
    })
  )
}
