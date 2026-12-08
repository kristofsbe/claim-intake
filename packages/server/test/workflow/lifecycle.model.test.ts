/**
 * Model-based test of the claim lifecycle (fast-check commands) against the
 * real workflow on the real engine: submit, approve, reject, request info,
 * let time pass (reminder/escalation/stale timers fire), restart the engine,
 * second approval. The model is a small state machine; after every command
 * the real claims must match it, and these invariants must hold:
 *
 * - exactly one CRM case per approved or rejected claim, none otherwise;
 * - at most one decision email per claim;
 * - no automatic decision after a timeout (waiting claims stay waiting);
 * - four-eyes: an approval above €1,500 needs a second approval by a
 *   different user with the manager role.
 */
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import * as fc from "fast-check"
import { ClaimService } from "../../src/claims/ClaimService.ts"
import { claimRow, makeTestApp, testTimers, uploadScenario, waitFor } from "../support/TestApp.ts"

type Actor = "hanne" | "mathieu"
type ModelState = "waiting_triage" | "waiting_review" | "waiting_info" | "waiting_second_approval" | "closed"
type Action = "approve" | "reject" | "request_info" | "not_a_claim" | "process_as_claim"
interface ModelClaim {
  id: string
  total: number
  state: ModelState
  outcome: "approved" | "rejected" | "not_a_claim" | null
  firstApprover: Actor | null
}
interface Model {
  claims: Array<ModelClaim>
}

const app = makeTestApp("claims_mbt_test")
beforeAll(() => app.init(), 60_000)
afterAll(() => app.dispose())

const run = <A, E>(e: Effect.Effect<A, E, never>) => app.run(e as never) as Promise<A>

/** Waits until the real claim settles in the state the model expects. */
const settle = async (c: ModelClaim) => {
  await run(
    waitFor(
      claimRow(c.id),
      (r) => r.state === c.state && (c.state !== "closed" || r.final_outcome === c.outcome),
      20_000
    ) as never
  )
}

const checkInvariants = async (m: Model) => {
  const sql = Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.all({
      crm: sql<{ claim_id: string; n: number }>`SELECT claim_id, count(*)::int AS n FROM crm_cases GROUP BY claim_id`,
      emails: sql<{ claim_id: string; n: number }>`
        SELECT claim_id, count(*)::int AS n FROM outbound_emails WHERE kind LIKE 'decision:%' GROUP BY claim_id`,
      approvals: sql<{ claim_id: string; wait: string; actor: string }>`
        SELECT claim_id, wait, actor FROM review_decisions WHERE action = 'approve' ORDER BY id`
    })
  ).pipe(Effect.orDie)
  const facts = await run(
    sql as never as Effect.Effect<{
      crm: ReadonlyArray<{ claim_id: string; n: number }>
      emails: ReadonlyArray<{ claim_id: string; n: number }>
      approvals: ReadonlyArray<{ claim_id: string; wait: string; actor: string }>
    }>
  )
  for (const c of m.claims) {
    const crm = facts.crm.find((r) => r.claim_id === c.id)?.n ?? 0
    const emails = facts.emails.find((r) => r.claim_id === c.id)?.n ?? 0
    const decided = c.outcome === "approved" || c.outcome === "rejected"
    expect(crm, `CRM cases for ${c.id}`).toBe(decided ? 1 : 0)
    expect(emails, `decision emails for ${c.id}`).toBeLessThanOrEqual(1)
    if (decided) expect(emails).toBe(1)
    if (c.outcome === "approved" && c.total > 1500) {
      const approvals = facts.approvals.filter((a) => a.claim_id === c.id)
      const second = approvals.find((a) => a.wait.startsWith("second/"))
      const first = approvals.filter((a) => a.wait.startsWith("review/")).at(-1)
      expect(second, "four-eyes second approval").toBeDefined()
      expect(second!.actor).toBe("mathieu")
      expect(second!.actor).not.toBe(first!.actor)
    }
  }
}

const decide = (id: string, actor: Actor, action: Action) =>
  run(
    Effect.flatMap(ClaimService, (s) =>
      s.decide(id, { actor, action, reason: action === "reject" || action === "request_info" ? "model test" : null })
    ).pipe(Effect.match({ onSuccess: () => "ok" as const, onFailure: (e) => e._tag })) as never
  ) as Promise<"ok" | string>

class Submit implements fc.AsyncCommand<Model, object> {
  readonly scenario: "auto" | "review" | "suggest" | "notaclaim"
  readonly total: number
  constructor(scenario: "auto" | "review" | "suggest" | "notaclaim", total: number) {
    this.scenario = scenario
    this.total = total
  }
  check = () => true
  async run(m: Model) {
    const id = await run(uploadScenario(this.scenario, this.total) as never as Effect.Effect<string>)
    const c: ModelClaim = {
      id,
      total: this.total,
      // A non-claim is never closed automatically: it waits in triage.
      state: this.scenario === "auto" ? "closed" : this.scenario === "notaclaim" ? "waiting_triage" : "waiting_review",
      outcome: this.scenario === "auto" ? "approved" : null,
      firstApprover: null
    }
    m.claims.push(c)
    await settle(c)
    await checkInvariants(m)
  }
  toString = () => `Submit(${this.scenario}, ${this.total})`
}

class Act implements fc.AsyncCommand<Model, object> {
  readonly pick: number
  readonly actor: Actor
  readonly action: Action
  constructor(pick: number, actor: Actor, action: Action) {
    this.pick = pick
    this.actor = actor
    this.action = action
  }
  check = (m: Readonly<Model>) => m.claims.length > 0
  async run(m: Model) {
    const c = m.claims[this.pick % m.claims.length]!
    await settle(c)
    const result = await decide(c.id, this.actor, this.action)
    // Model transition.
    const triageAction = this.action === "not_a_claim" || this.action === "process_as_claim"
    let allowed = c.state !== "closed" && (c.state === "waiting_triage") === triageAction
    // Four-eyes: every decision in the second step needs a manager other than the first approver.
    if (allowed && c.state === "waiting_second_approval") {
      allowed = this.actor === "mathieu" && c.firstApprover !== "mathieu"
    }
    expect(result, `${this.toString()} on ${c.state}`).toBe(allowed ? "ok" : "ActionNotAllowed")
    if (allowed) {
      if (this.action === "not_a_claim") {
        c.state = "closed"
        c.outcome = "not_a_claim"
      } else if (this.action === "process_as_claim") {
        c.state = "waiting_review"
      } else if (this.action === "reject") {
        c.state = "closed"
        c.outcome = "rejected"
      } else if (this.action === "request_info") {
        c.state = "waiting_info"
        c.firstApprover = null
      } else if (c.state === "waiting_second_approval") {
        c.state = "closed"
        c.outcome = "approved"
      } else if (c.total > 1500) {
        c.state = "waiting_second_approval"
        c.firstApprover = this.actor
      } else {
        c.state = "closed"
        c.outcome = "approved"
      }
    }
    await settle(c)
    await checkInvariants(m)
  }
  toString = () => `${this.action}(#${this.pick}, ${this.actor})`
}

class PassTime implements fc.AsyncCommand<Model, object> {
  readonly ms: number
  constructor(ms: number) {
    this.ms = ms
  }
  check = () => true
  async run(m: Model) {
    await new Promise((r) => setTimeout(r, this.ms))
    // Timers fire (reminder, escalation, stale) but nothing is decided automatically.
    for (const c of m.claims) await settle(c)
    await checkInvariants(m)
  }
  toString = () => `PassTime(${this.ms}ms)`
}

class Restart implements fc.AsyncCommand<Model, object> {
  check = () => true
  async run(m: Model) {
    await app.restart()
    for (const c of m.claims) await settle(c)
    await checkInvariants(m)
  }
  toString = () => "Restart"
}

const commands = [
  fc
    .tuple(
      fc.constantFrom("auto" as const, "review" as const, "review" as const, "suggest" as const, "notaclaim" as const),
      fc.constantFrom(200, 600, 1700)
    )
    .map(([s, t]) => new Submit(s, s === "auto" ? Math.min(t, 400) : t)),
  fc
    .tuple(
      fc.nat(),
      fc.constantFrom<Actor>("hanne", "mathieu"),
      fc.constantFrom<Action>("approve", "approve", "reject", "request_info", "not_a_claim", "process_as_claim")
    )
    .map(([p, a, x]) => new Act(p, a, x)),
  fc.integer({ min: 300, max: testTimers.staleMs }).map((ms) => new PassTime(ms)),
  fc.constant(new Restart())
]

describe("claim lifecycle (model-based)", () => {
  it("matches the model and keeps the invariants under any sequence of commands", async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands(commands, { maxCommands: 10 }), async (cmds) => {
        await fc.asyncModelRun(() => ({ model: { claims: [] }, real: {} }), cmds)
      }),
      { numRuns: 10, endOnFailure: true }
    )
  }, 600_000)
})
