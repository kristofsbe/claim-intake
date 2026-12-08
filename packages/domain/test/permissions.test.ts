import { describe, expect, it } from "@effect/vitest"
import * as fc from "fast-check"
import type { ClaimState, ReviewAction, UserId } from "../src/Claim.ts"
import { canDecide, canEdit } from "../src/rules/Permissions.ts"

const attempt = (
  state: ClaimState,
  action: ReviewAction,
  actor: UserId,
  extra: { reason?: string; first?: UserId } = {}
) => canDecide({ state, action, actor, reason: extra.reason ?? null, firstApprovalBy: extra.first ?? null })._tag

describe("canDecide", () => {
  it("triage takes only not-a-claim / process-as-claim", () => {
    expect(attempt("waiting_triage", "not_a_claim", "hanne")).toBe("Allowed")
    expect(attempt("waiting_triage", "process_as_claim", "hanne")).toBe("Allowed")
    expect(attempt("waiting_triage", "approve", "hanne")).toBe("Denied")
    expect(attempt("waiting_review", "not_a_claim", "hanne")).toBe("Denied")
  })

  it("a rejection and a request for information need a reason", () => {
    expect(attempt("waiting_review", "reject", "hanne")).toBe("Denied")
    expect(attempt("waiting_review", "reject", "hanne", { reason: "out of warranty" })).toBe("Allowed")
    expect(attempt("waiting_review", "request_info", "hanne", { reason: "  " })).toBe("Denied")
  })

  it("four-eyes: the second step belongs to a different manager", () => {
    expect(attempt("waiting_second_approval", "approve", "hanne", { first: "mathieu" })).toBe("Denied")
    expect(attempt("waiting_second_approval", "approve", "mathieu", { first: "mathieu" })).toBe("Denied")
    expect(attempt("waiting_second_approval", "approve", "sofie", { first: "mathieu" })).toBe("Allowed")
    expect(attempt("waiting_second_approval", "reject", "hanne", { first: "mathieu", reason: "x" })).toBe("Denied")
  })

  it("nobody decides a claim that isn't waiting, and the system never decides", () => {
    const states = ["received", "extracting", "finalising", "closed", "failed"] as const
    const actions = ["approve", "reject", "request_info", "not_a_claim", "process_as_claim"] as const
    fc.assert(
      fc.property(
        fc.constantFrom(...states),
        fc.constantFrom(...actions),
        fc.constantFrom<UserId>("hanne", "mathieu", "sofie"),
        (s, a, u) => attempt(s, a, u, { reason: "r" }) === "Denied"
      )
    )
    expect(attempt("waiting_review", "approve", "system")).toBe("Denied")
  })

  it("fields are editable only while a review is open", () => {
    expect(canEdit("waiting_review")).toBe(true)
    expect(canEdit("waiting_info")).toBe(true)
    expect(canEdit("waiting_second_approval")).toBe(false)
    expect(canEdit("waiting_triage")).toBe(false)
  })
})
