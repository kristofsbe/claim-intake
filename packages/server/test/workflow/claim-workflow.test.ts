/**
 * The claim workflow end to end on the real engine (cluster on the test
 * Postgres), with a scripted pipeline and second-scale timers.
 */
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import type { ClaimRepo } from "../../src/claims/ClaimRepo.ts"
import { ClaimService } from "../../src/claims/ClaimService.ts"
import { claimRow, makeTestApp, uploadScenario, waitFor } from "../support/TestApp.ts"

const app = makeTestApp("claims_wf_test")
beforeAll(() => app.init(), 60_000)
afterAll(() => app.dispose())

const state = (id: string) => claimRow(id).pipe(Effect.map((r) => r.state))
const decide = (
  id: string,
  actor: "hanne" | "mathieu" | "sofie",
  action: "approve" | "reject" | "request_info" | "not_a_claim" | "process_as_claim",
  reason: string | null = null
) => Effect.flatMap(ClaimService, (s) => s.decide(id, { actor, action, reason }))

const counts = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [crm] = yield* sql<{ n: string }>`SELECT count(*)::text AS n FROM crm_cases WHERE claim_id = ${id}`
    const emails = yield* sql<{ kind: string; attempts: number; sent: boolean }>`
      SELECT kind, attempts, sent_at IS NOT NULL AS sent FROM outbound_emails WHERE claim_id = ${id} ORDER BY kind`
    return { crm: Number(crm!.n), emails }
  }).pipe(Effect.orDie)

const run = <A, E>(e: Effect.Effect<A, E, ClaimService | ClaimRepo | SqlClient.SqlClient>) =>
  app.run(e as never) as Promise<A>

describe("ClaimWorkflow", () => {
  it("auto-approves a clean small claim: one CRM case, one email, closed", async () => {
    const id = await run(uploadScenario("auto", 300))
    await run(waitFor(state(id), (s) => s === "closed"))
    const row = await run(claimRow(id))
    expect(row.final_outcome).toBe("approved")
    const c = await run(counts(id))
    expect(c.crm).toBe(1)
    expect(c.emails).toEqual([{ kind: "decision:approved", attempts: 1, sent: true }])
    expect(app.sent.filter((m) => m.messageId.startsWith(id)).length).toBe(1)
  })

  it("never closes a non-claim on its own: a person confirms it in triage", async () => {
    const id = await run(uploadScenario("notaclaim", 0))
    await run(waitFor(claimRow(id), (r) => r.state === "waiting_triage" && r.pending_wait === "triage/1"))
    // Review actions don't apply in triage.
    expect((await run(decide(id, "hanne", "approve").pipe(Effect.flip)))._tag).toBe("ActionNotAllowed")
    await run(decide(id, "hanne", "not_a_claim"))
    await run(waitFor(state(id), (s) => s === "closed"))
    const row = await run(claimRow(id))
    expect(row.final_outcome).toBe("not_a_claim")
    expect(await run(counts(id))).toEqual({ crm: 0, emails: [] })
  })

  it("triage can send the document on as a claim", async () => {
    const id = await run(uploadScenario("notaclaim", 200))
    await run(waitFor(state(id), (s) => s === "waiting_triage"))
    await run(decide(id, "hanne", "process_as_claim"))
    await run(waitFor(claimRow(id), (r) => r.state === "waiting_review" && r.pending_wait === "review/1"))
    expect((await run(claimRow(id))).extraction).not.toBeNull()
  })

  it("triage waits are reminded and escalated like reviews, never decided by a timer", async () => {
    const id = await run(uploadScenario("notaclaim", 0))
    await run(waitFor(claimRow(id), (r) => r.escalated && r.state === "waiting_triage"))
    expect((await run(claimRow(id))).final_outcome).toBeNull()
  })

  it("marks a failing step as failed", async () => {
    const id = await run(uploadScenario("fail", 100))
    await run(waitFor(state(id), (s) => s === "failed"))
  })

  it("reminds, escalates and marks stale, but never decides by itself", async () => {
    const id = await run(uploadScenario("review", 250))
    await run(waitFor(claimRow(id), (r) => r.state === "waiting_review" && r.assignee === "hanne"))
    await run(waitFor(claimRow(id), (r) => r.reminded))
    await run(waitFor(claimRow(id), (r) => r.escalated && r.assignee === "mathieu"))
    await run(waitFor(claimRow(id), (r) => r.stale))
    await Effect.runPromise(Effect.sleep("1 second"))
    const row = await run(claimRow(id))
    expect(row.state).toBe("waiting_review")
    expect(row.final_outcome).toBeNull()
    const kinds = (await run(counts(id))).emails.map((e) => e.kind)
    expect(kinds).toEqual(["escalation:review/1", "reminder:review/1"])
    // A human still decides.
    await run(decide(id, "mathieu", "approve"))
    await run(waitFor(state(id), (s) => s === "closed"))
    expect((await run(counts(id))).crm).toBe(1)
  })

  it("suggest_reject still waits for a human; a rejection needs a reason", async () => {
    const id = await run(uploadScenario("suggest", 400))
    await run(waitFor(state(id), (s) => s === "waiting_review"))
    const err = await run(decide(id, "hanne", "reject", "").pipe(Effect.flip))
    expect(err._tag).toBe("ActionNotAllowed")
    await run(decide(id, "hanne", "reject", "Out of warranty"))
    await run(waitFor(state(id), (s) => s === "closed"))
    const row = await run(claimRow(id))
    expect(row.final_outcome).toBe("rejected")
    expect(row.close_reason).toBe("Out of warranty")
    expect((await run(counts(id))).emails.map((e) => e.kind)).toContain("decision:rejected")
  })

  it("four-eyes: above €1,500 needs a second approval by a different manager", async () => {
    const id = await run(uploadScenario("review", 1650))
    await run(waitFor(state(id), (s) => s === "waiting_review"))
    await run(decide(id, "hanne", "approve"))
    await run(waitFor(state(id), (s) => s === "waiting_second_approval"))
    expect((await run(claimRow(id))).first_approval_by).toBe("hanne")
    const sameUser = await run(decide(id, "hanne", "approve").pipe(Effect.flip))
    expect(sameUser._tag).toBe("ActionNotAllowed")
    expect((await run(counts(id))).crm).toBe(0)
    await run(decide(id, "mathieu", "approve"))
    await run(waitFor(state(id), (s) => s === "closed"))
    expect((await run(claimRow(id))).final_outcome).toBe("approved")
    expect((await run(counts(id))).crm).toBe(1)
  })

  it("a manager who approved first can't also give the second approval", async () => {
    const id = await run(uploadScenario("review", 2000))
    await run(waitFor(state(id), (s) => s === "waiting_review"))
    await run(decide(id, "mathieu", "approve"))
    await run(waitFor(state(id), (s) => s === "waiting_second_approval"))
    const err = await run(decide(id, "mathieu", "approve").pipe(Effect.flip))
    expect(err._tag).toBe("ActionNotAllowed")
    // A handler can't give a second approval either.
    expect((await run(decide(id, "hanne", "approve").pipe(Effect.flip)))._tag).toBe("ActionNotAllowed")
    // The other manager is assigned and can.
    expect((await run(claimRow(id))).assignee).toBe("sofie")
    await run(decide(id, "sofie", "approve"))
    await run(waitFor(state(id), (s) => s === "closed"))
    const row = await run(claimRow(id))
    expect(row.final_outcome).toBe("approved")
    expect(row.assignee).toBeNull()
  })

  it("request info emails the submitter and waits again", async () => {
    const id = await run(uploadScenario("review", 200))
    await run(waitFor(state(id), (s) => s === "waiting_review"))
    await run(decide(id, "hanne", "request_info", "Please send the invoice."))
    await run(waitFor(claimRow(id), (r) => r.state === "waiting_info" && r.pending_wait === "review/2"))
    expect((await run(counts(id))).emails.map((e) => e.kind)).toContain("info:review/1")
    await run(decide(id, "hanne", "approve"))
    await run(waitFor(state(id), (s) => s === "closed"))
  })

  it("two decisions racing for the same wait: exactly one wins", async () => {
    const id = await run(uploadScenario("review", 100))
    await run(waitFor(state(id), (s) => s === "waiting_review"))
    const results = await run(
      Effect.all([decide(id, "hanne", "approve"), decide(id, "mathieu", "reject", "no")], {
        concurrency: "unbounded",
        mode: "result"
      })
    )
    const wins = results.filter((r) => r._tag === "Success")
    expect(wins).toHaveLength(1)
    await run(waitFor(state(id), (s) => s === "closed"))
    const row = await run(claimRow(id))
    expect(["approved", "rejected"]).toContain(row.final_outcome)
    expect((await run(counts(id))).crm).toBe(1)
  })

  it("survives a restart while waiting and finishes exactly once", async () => {
    const id = await run(uploadScenario("review", 1800))
    await run(waitFor(state(id), (s) => s === "waiting_review"))
    await app.restart()
    await run(decide(id, "hanne", "approve"))
    await run(waitFor(state(id), (s) => s === "waiting_second_approval"))
    await app.restart()
    await run(decide(id, "mathieu", "approve"))
    await run(waitFor(state(id), (s) => s === "closed"))
    const c = await run(counts(id))
    expect(c.crm).toBe(1)
    expect(c.emails.filter((e) => e.kind.startsWith("decision:"))).toEqual([
      { kind: "decision:approved", attempts: 1, sent: true }
    ])
  }, 60_000)
})
