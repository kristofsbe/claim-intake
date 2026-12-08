import { emptyClaim } from "@claim-intake/domain"
import { describe, expect, it } from "vitest"
import { parseAmount, toModelClaim, toWarrantyClaim } from "../../src/llm/Prompts.ts"

describe("model claim shape", () => {
  it("turns empty strings into null and amounts into numbers", () => {
    const model = toModelClaim(emptyClaim)
    const claim = toWarrantyClaim({
      ...model,
      brand: " Noordwind ",
      totalAmount: "431.50",
      labourHours: "",
      parts: [{ partNumber: "NW-P-FLOW", description: "", amount: "1.234,50" }]
    })
    expect(claim.brand).toBe("Noordwind")
    expect(claim.totalAmount).toBe(431.5)
    expect(claim.labourHours).toBeNull()
    expect(claim.serialNumber).toBeNull()
    expect(claim.parts).toEqual([{ partNumber: "NW-P-FLOW", description: null, amount: 1234.5 }])
  })

  it("round-trips a claim", () => {
    const claim = {
      ...emptyClaim,
      brand: "Noordwind",
      totalAmount: 431.5,
      parts: [{ partNumber: "X", description: null, amount: 12 }]
    }
    expect(toWarrantyClaim(toModelClaim(claim))).toEqual(claim)
  })

  it("parses amounts as written", () => {
    expect(parseAmount("€ 1.234,50")).toBe(1234.5)
    expect(parseAmount("1,234.50")).toBe(1234.5)
    expect(parseAmount("abc")).toBeNull()
  })
})
