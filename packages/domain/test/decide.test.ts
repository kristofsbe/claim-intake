import { describe, expect, it } from "@effect/vitest"
import * as fc from "fast-check"
import { defaultPolicy } from "../src/Decision.ts"
import { type RuleResult, type RuleStatus, ruleIds } from "../src/RuleResult.ts"
import { type DecideInput, decide } from "../src/rules/Decide.ts"
import { type FieldEvidence, requiredFields } from "../src/WarrantyClaim.ts"
import { cleanClaim } from "./fixtures.ts"

const allPass: ReadonlyArray<RuleResult> = ruleIds.map((rule) => ({ rule, status: "pass", message: "", fields: [] }))
const confident: Record<string, FieldEvidence> = Object.fromEntries(
  requiredFields.map((f) => [f, { confidence: 0.95, source: null }])
)
const base: DecideInput = {
  values: cleanClaim,
  evidence: confident,
  rules: allPass,
  documentConfidence: 0.97,
  policy: defaultPolicy
}

describe("decide", () => {
  it("auto-approves a clean, confident, small claim", () => {
    const d = decide(base)
    expect(d.outcome).toBe("auto_approve")
    expect(d.reasons).toEqual([])
    expect(d.requiresSecondApproval).toBe(false)
  })

  it("sends a claim just over €500 to review", () => {
    const d = decide({ ...base, values: { ...cleanClaim, totalAmount: 512 } })
    expect(d.outcome).toBe("review")
    expect(d.reasons.map((r) => r.code)).toContain("amount_over_auto_limit")
  })

  it("requires four-eyes over €1,500", () => {
    const d = decide({ ...base, values: { ...cleanClaim, totalAmount: 1650 } })
    expect(d.outcome).toBe("review")
    expect(d.requiresSecondApproval).toBe(true)
  })

  it("suggests (never makes) a rejection when out of warranty", () => {
    const rules = allPass.map((r) => (r.rule === "R4" ? { ...r, status: "fail" as const } : r))
    const d = decide({ ...base, rules })
    expect(d.outcome).toBe("suggest_reject")
    expect(d.reasons.map((r) => r.code)).toContain("out_of_warranty")
  })

  it("reviews a low-confidence serial", () => {
    const d = decide({ ...base, evidence: { ...confident, serialNumber: { confidence: 0.4, source: null } } })
    expect(d.outcome).toBe("review")
    expect(d.reasons).toContainEqual(expect.objectContaining({ code: "low_confidence", subject: "serialNumber" }))
  })

  it("never auto-approves when a rule result is missing", () => {
    expect(decide({ ...base, rules: allPass.filter((r) => r.rule !== "R5") }).outcome).toBe("review")
  })

  it("reviews a missing required field and an uncertain document type", () => {
    expect(decide({ ...base, values: { ...cleanClaim, serialNumber: null } }).outcome).toBe("review")
    expect(decide({ ...base, documentConfidence: 0.6 }).outcome).toBe("review")
  })
})

// Property tests -------------------------------------------------------------

const arbStatus = fc.constantFrom<RuleStatus>("pass", "pass", "pass", "fail", "unknown")
const arbInput: fc.Arbitrary<DecideInput> = fc
  .record({
    statuses: fc.array(arbStatus, { minLength: 7, maxLength: 7 }),
    confidences: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), {
      minLength: requiredFields.length,
      maxLength: requiredFields.length
    }),
    total: fc.option(fc.double({ min: 0, max: 5000, noNaN: true }), { nil: null }),
    documentConfidence: fc.double({ min: 0, max: 1, noNaN: true }),
    dropField: fc.option(fc.constantFrom(...requiredFields), { nil: null })
  })
  .map(({ statuses, confidences, total, documentConfidence, dropField }) => ({
    values: {
      ...cleanClaim,
      totalAmount: total,
      ...(dropField && dropField !== "totalAmount" ? { [dropField]: null } : {})
    },
    evidence: Object.fromEntries(requiredFields.map((f, i) => [f, { confidence: confidences[i]!, source: null }])),
    rules: ruleIds.map((rule, i) => ({ rule, status: statuses[i]!, message: "", fields: [] })),
    documentConfidence,
    policy: defaultPolicy
  }))

describe("decide properties", () => {
  it("never auto-rejects: the only outcomes are approve, suggest-reject or review", () => {
    fc.assert(
      fc.property(arbInput, (input) => ["auto_approve", "suggest_reject", "review"].includes(decide(input).outcome))
    )
  })

  it("total > 1500 always requires a second approval and is never auto-approved", () => {
    fc.assert(
      fc.property(arbInput, (input) => {
        const d = decide(input)
        if (input.values.totalAmount !== null && input.values.totalAmount > 1500) {
          expect(d.requiresSecondApproval).toBe(true)
          expect(d.outcome).not.toBe("auto_approve")
        }
      })
    )
  })

  it("any failing or unknown rule means no auto-approval", () => {
    fc.assert(
      fc.property(arbInput, (input) => {
        if (input.rules.some((r) => r.status !== "pass")) expect(decide(input).outcome).not.toBe("auto_approve")
      })
    )
  })

  it("auto-approval implies every condition of the policy", () => {
    fc.assert(
      fc.property(arbInput, (input) => {
        if (decide(input).outcome !== "auto_approve") return
        expect(input.values.totalAmount).not.toBeNull()
        expect(input.values.totalAmount!).toBeLessThanOrEqual(500)
        expect(input.documentConfidence).toBeGreaterThanOrEqual(defaultPolicy.documentConfidenceThreshold)
        for (const f of requiredFields) expect(input.evidence[f]!.confidence).toBeGreaterThanOrEqual(0.8)
      })
    )
  })

  it("monotonic: making any input worse never turns a non-approval into an auto-approval", () => {
    const worsen = fc.oneof(
      fc.record({
        kind: fc.constant("rule" as const),
        index: fc.integer({ min: 0, max: 6 }),
        status: fc.constantFrom<RuleStatus>("fail", "unknown")
      }),
      fc.record({
        kind: fc.constant("confidence" as const),
        field: fc.constantFrom(...requiredFields),
        by: fc.double({ min: 0, max: 1, noNaN: true })
      }),
      fc.record({ kind: fc.constant("amount" as const), by: fc.double({ min: 0, max: 3000, noNaN: true }) }),
      fc.record({ kind: fc.constant("document" as const), by: fc.double({ min: 0, max: 1, noNaN: true }) })
    )
    fc.assert(
      fc.property(arbInput, worsen, (input, w) => {
        const worse: DecideInput =
          w.kind === "rule"
            ? { ...input, rules: input.rules.map((r, i) => (i === w.index ? { ...r, status: w.status } : r)) }
            : w.kind === "confidence"
              ? {
                  ...input,
                  evidence: {
                    ...input.evidence,
                    [w.field]: { confidence: Math.max(0, input.evidence[w.field]!.confidence - w.by), source: null }
                  }
                }
              : w.kind === "amount"
                ? {
                    ...input,
                    values: {
                      ...input.values,
                      totalAmount: input.values.totalAmount === null ? null : input.values.totalAmount + w.by
                    }
                  }
                : { ...input, documentConfidence: Math.max(0, input.documentConfidence - w.by) }
        if (decide(input).outcome !== "auto_approve") expect(decide(worse).outcome).not.toBe("auto_approve")
      })
    )
  })
})
