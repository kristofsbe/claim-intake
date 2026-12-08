/**
 * The claim lifecycle as one durable workflow, keyed by claim id.
 *
 *   prepare → classify → (not a claim → close) → extract → validate → decide
 *   auto_approve → finalise
 *   review / suggest_reject → wait for a human, racing reminder (24 h),
 *     escalation (72 h) and stale (5 d) timers; request_info → email the
 *     submitter and wait again; approve above €1,500 → a second, sequential
 *     wait for a different manager (four-eyes)
 *   finalise → CRM case (transactional, exactly once) → email the submitter
 *     (outbox, exactly once) → close
 *
 * One workflow with sequential waits, no child workflows (see the spike notes
 * on effect issues #10124 and #10838). Every name used here (activities,
 * deferreds, races, clocks) is part of the replay contract: renaming one
 * breaks claims that are waiting.
 *
 * Every wake-up replays this function from the top; completed activities and
 * races come back from storage. Anything with side effects or that reads the
 * database is therefore inside an activity.
 */
import { Decision, ReviewDecision, RuleResult, type UserId } from "@claim-intake/domain"
import { Context, Effect, Schema } from "effect"
import { ClusterSchema } from "effect/cluster"
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow"
import { ClassifyStepResult, Pipeline, StepFailed } from "../claims/Pipeline.ts"
import { AppConfig } from "../config/AppConfig.ts"
import { ActivityFailed, ClaimActivities, type FinalOutcome, type WaitKind } from "./ClaimActivities.ts"

export const ClaimWorkflow = Workflow.make("ClaimWorkflow", {
  payload: { claimId: Schema.String },
  idempotencyKey: ({ claimId }) => claimId,
  success: Schema.Literals(["approved", "rejected", "not_a_claim", "failed"])
})

/** The deferred a human decision completes for a given wait ("review/1", "second/1", …). */
export const decisionDeferred = (wait: string) => DurableDeferred.make(`decision:${wait}`, { success: ReviewDecision })

const transactional = Context.make(ClusterSchema.WithTransaction, true)

const Timeout = Schema.Literal("timeout")

type StepError = StepFailed | ActivityFailed
const StepErrors = Schema.Union([StepFailed, ActivityFailed])

export const ClaimWorkflowLive = ClaimWorkflow.toLayer(
  Effect.fn("ClaimWorkflow")(function* ({ claimId }) {
    const pipeline = yield* Pipeline
    const acts = yield* ClaimActivities
    const { timers, crmAdapter } = yield* AppConfig

    /** An activity with no result to keep. */
    const step = <R>(name: string, execute: Effect.Effect<void, StepError, R>) =>
      Activity.make({ name, execute, error: StepErrors })

    // Recording the failure can't itself fail (acts.fail has no error channel).
    const markFailed = (at: string, message: string) =>
      Activity.make({ name: "fail", execute: acts.fail(claimId, at, message) }).pipe(Effect.as("failed" as const))

    /** An activity whose result is stored and replayed through `success`. */
    const stepWith = <S extends Schema.Top, R>(
      name: string,
      success: S,
      execute: Effect.Effect<S["Type"], StepError, R>
    ) => Activity.make({ name, success, execute, error: StepErrors })

    // Races the human decision against one timer. Short demo timers must stay
    // durable too, hence inMemoryThreshold 0.
    const raceTimer = (wait: string, label: string, ms: number) =>
      DurableDeferred.raceAll({
        name: `${wait}/${label}`,
        success: Schema.Union([ReviewDecision, Timeout]),
        error: Schema.Never,
        effects: [
          DurableDeferred.await(decisionDeferred(wait)),
          DurableClock.sleep({ name: `${wait}/${label}`, duration: Math.max(1, ms), inMemoryThreshold: 0 }).pipe(
            Effect.as("timeout" as const)
          )
        ]
      })

    /** Waits for a decision on `wait`: reminder, then escalation, then stale; never decides by itself. */
    const awaitDecision = Effect.fnUntraced(function* (wait: string, kind: WaitKind) {
      yield* step(`wait/${wait}`, acts.startWait(claimId, wait, kind))
      const first = yield* raceTimer(wait, "remind", timers.reminderMs)
      if (first !== "timeout") return first
      yield* step(`remind/${wait}`, acts.remind(claimId, wait))
      const second = yield* raceTimer(wait, "escalate", timers.escalationMs - timers.reminderMs)
      if (second !== "timeout") return second
      yield* step(`escalate/${wait}`, acts.escalate(claimId, wait))
      const third = yield* raceTimer(wait, "stale", timers.staleMs - timers.escalationMs)
      if (third !== "timeout") return third
      yield* step(`stale/${wait}`, acts.markStale(claimId, wait))
      return yield* DurableDeferred.await(decisionDeferred(wait))
    })

    const finalise = Effect.fnUntraced(function* (outcome: FinalOutcome, reason: string | null, actor: UserId) {
      // The CRM write commits in the same transaction as the engine's record
      // of this activity, so a crash can never produce a second case.
      yield* Activity.make({
        name: "crm",
        execute: acts.createCrmCase(claimId, outcome, reason),
        success: Schema.String,
        error: ActivityFailed,
        // Only the Postgres adapter can share the engine's transaction; the
        // remote CRMs are idempotent by external id instead.
        ...(crmAdapter === "postgres" ? { annotations: transactional } : {})
      })
      yield* step("notify", acts.notifySubmitter(claimId, outcome, reason))
      yield* step("close", acts.close(claimId, outcome, reason, actor))
      return outcome
    })

    const body = Effect.gen(function* () {
      yield* step("prepare", pipeline.prepare(claimId))
      const cls = yield* stepWith("classify", ClassifyStepResult, pipeline.classify(claimId))
      if (!cls.isClaim) {
        // Never close on the model's word: a person confirms "not a claim" or
        // sends it on as a claim (same reminder and escalation timers).
        const t = yield* awaitDecision("triage/1", "triage")
        if (t.action === "not_a_claim") {
          yield* step(
            "close-not-a-claim",
            acts.close(
              claimId,
              "not_a_claim",
              t.reason ??
                `Confirmed not a claim (classified as ${cls.documentType.replace("_", " ")}, ${Math.round(cls.confidence * 100)}%).`,
              t.actor
            )
          )
          return "not_a_claim" as const
        }
      }
      yield* step("extract", pipeline.extract(claimId))
      yield* stepWith("validate", Schema.Array(RuleResult), pipeline.validate(claimId))
      const decision = yield* stepWith("decide", Decision, pipeline.decide(claimId))
      yield* step("record-decision", acts.recordDecision(claimId, decision))

      if (decision.outcome === "auto_approve") {
        return yield* finalise("approved", "Auto-approved: all rules pass with confident extraction.", "system")
      }

      let round = 1
      while (true) {
        const wait = `review/${round}`
        const d = yield* awaitDecision(wait, round === 1 ? "review" : "info")
        if (d.action === "reject") return yield* finalise("rejected", d.reason, d.actor)
        if (d.action === "request_info") {
          yield* step(`info/${round}`, acts.requestInfo(claimId, wait, d.reason ?? ""))
          round++
          continue
        }
        // Approved. Four-eyes above the limit: a second, sequential wait.
        const fourEyes = yield* stepWith(`four-eyes/${round}`, Schema.Boolean, acts.needsSecondApproval(claimId))
        if (!fourEyes) return yield* finalise("approved", null, d.actor)
        yield* step(`first-approval/${round}`, acts.recordFirstApproval(claimId, d.actor))
        const d2 = yield* awaitDecision(`second/${round}`, "second")
        if (d2.action === "approve") return yield* finalise("approved", null, d2.actor)
        if (d2.action === "reject") return yield* finalise("rejected", d2.reason, d2.actor)
        yield* step(`info/second/${round}`, acts.requestInfo(claimId, `second/${round}`, d2.reason ?? ""))
        // The information may change the claim: the next round starts from a fresh first approval.
        yield* step(`clear-first-approval/${round}`, acts.clearFirstApproval(claimId))
        round++
      }
    })

    return yield* body.pipe(
      Effect.catchTags({
        StepFailed: (e) => markFailed(e.step, e.message),
        ActivityFailed: (e) => markFailed(e.step, e.message)
      })
    )
  })
)
