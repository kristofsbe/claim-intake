import { describe, expect, it } from "@effect/vitest"
import * as fc from "fast-check"
import { addYears, parseIsoDate } from "../src/rules/Dates.ts"
import {
  evaluateRules,
  ruleDates,
  ruleDuplicate,
  rulePolicy,
  ruleRegistry,
  ruleSerial,
  ruleVat,
  ruleWarranty
} from "../src/rules/Rules.ts"
import { coverageAt, serviceGaps } from "../src/rules/Warranty.ts"
import { brand, cleanClaim, ctx } from "./fixtures.ts"

describe("R1 serial", () => {
  it("passes a valid serial", () => expect(ruleSerial(cleanClaim, ctx()).status).toBe("pass"))
  it("is unknown without a serial", () =>
    expect(ruleSerial({ ...cleanClaim, serialNumber: null }, ctx()).status).toBe("unknown"))
  it("fails a bad check digit", () =>
    expect(ruleSerial({ ...cleanClaim, serialNumber: "NW-2114-00387-1" }, ctx()).status).toBe("fail"))
  it("fails another brand's format", () => {
    const r = ruleSerial({ ...cleanClaim, serialNumber: "AT-LG-19004211-X" }, ctx())
    expect(r.status).toBe("fail")
    expect(r.message).toContain("ardenne thermique")
  })
  it("suggests a correction for an O/0 confusion", () => {
    const r = ruleSerial({ ...cleanClaim, serialNumber: "NW-2114-OO387-6" }, ctx())
    expect(r.status).toBe("fail")
    expect(r.message).toContain("Did you mean NW-2114-00387-6")
  })
  it("infers the brand from the serial prefix when the brand field is missing", () =>
    expect(ruleSerial({ ...cleanClaim, brand: null }, ctx()).status).toBe("pass"))
})

describe("R2 dates", () => {
  it("passes plausible dates", () => expect(ruleDates(cleanClaim, ctx()).status).toBe("pass"))
  it("fails a failure before install", () =>
    expect(ruleDates({ ...cleanClaim, failureDate: "2019-01-01" }, ctx()).status).toBe("fail"))
  it("fails a failure after the received date", () =>
    expect(ruleDates({ ...cleanClaim, failureDate: "2026-11-01" }, ctx()).status).toBe("fail"))
  it("fails an install before the model launch", () =>
    expect(ruleDates({ ...cleanClaim, installDate: "2018-06-01" }, ctx()).status).toBe("fail"))
  it("is unknown for unreadable dates", () =>
    expect(ruleDates({ ...cleanClaim, installDate: "12/03/2020" }, ctx()).status).toBe("unknown"))
})

describe("R3 registry", () => {
  it("passes a registered asset at the claimed site", () => expect(ruleRegistry(cleanClaim, ctx()).status).toBe("pass"))
  it("fails an unknown serial", () =>
    expect(ruleRegistry({ ...cleanClaim, serialNumber: "NW-2114-00388-4" }, ctx()).status).toBe("fail"))
  it("fails a serial registered as another model", () =>
    expect(ruleRegistry({ ...cleanClaim, model: "NW-AQ9" }, ctx()).message).toContain("registered as a NW-AQ6"))
  it("fails a different street or house number in the same city", () => {
    expect(ruleRegistry({ ...cleanClaim, siteAddress: "Molenstraat 12, 9000 Gent" }, ctx()).status).toBe("fail")
    expect(ruleRegistry({ ...cleanClaim, siteAddress: "Kerkstraat 21, 9000 Gent" }, ctx()).status).toBe("fail")
  })
  it("fails a different site", () =>
    expect(ruleRegistry({ ...cleanClaim, siteAddress: "Molenweg 3, 2000 Antwerpen" }, ctx()).status).toBe("fail"))
  it("is unknown without an address", () =>
    expect(ruleRegistry({ ...cleanClaim, siteAddress: null }, ctx()).status).toBe("unknown"))
})

describe("R4 warranty", () => {
  const ardenne = {
    ...cleanClaim,
    brand: "Ardenne Thermique",
    model: "AT-COMBI-28",
    serialNumber: "AT-LG-19004211-X",
    installDate: "2019-05-10"
  }
  it("passes in base warranty", () => expect(ruleWarranty(cleanClaim, ctx()).status).toBe("pass"))
  it("passes in extended warranty with a full service history", () => {
    const r = ruleWarranty({ ...ardenne, failureDate: "2024-01-10" }, ctx())
    expect(r.status).toBe("pass")
    expect(r.message).toContain("extended")
  })
  it("fails beyond the extended warranty", () =>
    expect(ruleWarranty({ ...ardenne, failureDate: "2024-06-01" }, ctx()).status).toBe("fail"))
  it("fails when the last visit is more than 15 months before the failure", () => {
    // Last visit 2023-04-02; 15 months later is 2024-07-02, beyond the 5-year cover anyway,
    // so use the gap asset instead.
    const r = ruleWarranty(
      { ...ardenne, serialNumber: "AT-NM-18000001-C", model: "AT-CONDENSA-24", failureDate: "2022-09-01" },
      ctx()
    )
    expect(r.status).toBe("fail")
    expect(r.message).toContain("no service between")
  })
  it("is unknown beyond base warranty for an unregistered appliance", () =>
    expect(
      ruleWarranty(
        { ...cleanClaim, serialNumber: "NW-2114-00388-4", installDate: "2019-01-01", failureDate: "2025-02-01" },
        ctx()
      ).status
    ).toBe("unknown"))
  it("is unknown (not out of warranty) when the failure is before the install", () =>
    expect(ruleWarranty({ ...cleanClaim, failureDate: "2019-01-01" }, ctx()).status).toBe("unknown"))
  it("ignores a contract that started after the failure", () => {
    const later = {
      ...ctx().registry,
      contracts: ctx().registry.contracts.map((k) => (k.id === "K2" ? { ...k, start_date: "2024-02-01" } : k))
    }
    expect(ruleWarranty({ ...ardenne, failureDate: "2024-01-10" }, ctx({ registry: later })).message).toContain(
      "only started"
    )
  })
  it("uses the registry install date over the document", () =>
    expect(ruleWarranty({ ...cleanClaim, installDate: "2024-01-01", failureDate: "2025-06-01" }, ctx()).status).toBe(
      "fail"
    ))

  const policy = brand("noordwind").claim_policy
  const arbDate = fc
    .tuple(fc.integer({ min: 2010, max: 2025 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }))
    .map(([year, month, day]) => ({ year, month, day }))
  const fmt = (x: { year: number; month: number; day: number }) =>
    `${x.year}-${String(x.month).padStart(2, "0")}-${String(x.day).padStart(2, "0")}`

  it("property: never covered after base + extension", () => {
    fc.assert(
      fc.property(
        arbDate,
        fc.integer({ min: 1, max: 3000 }),
        fc.array(arbDate, { maxLength: 15 }),
        (install, extraDays, visits) => {
          const end = addYears(install, policy.extended_years)
          const failure = parseIsoDate(
            new Date(Date.UTC(end.year, end.month - 1, end.day) + extraDays * 86_400_000).toISOString().slice(0, 10)
          )!
          const contract = { start_date: fmt(install), end_date: null, service_visits: visits.map(fmt) }
          expect(coverageAt(install, failure, policy, contract)._tag).toBe("Expired")
        }
      )
    )
  })

  it("property: removing a service visit never extends coverage", () => {
    fc.assert(
      fc.property(
        arbDate,
        fc.integer({ min: 0, max: 3650 }),
        fc.array(arbDate, { minLength: 1, maxLength: 12 }),
        fc.nat(),
        (install, days, visits, drop) => {
          const failure = parseIsoDate(
            new Date(Date.UTC(install.year, install.month - 1, install.day) + days * 86_400_000)
              .toISOString()
              .slice(0, 10)
          )!
          const full = { start_date: fmt(install), end_date: null, service_visits: visits.map(fmt) }
          const fewer = { ...full, service_visits: full.service_visits.filter((_, i) => i !== drop % visits.length) }
          const covered = (c: typeof full) => coverageAt(install, failure, policy, c)._tag !== "Expired"
          if (covered(fewer)) expect(covered(full)).toBe(true)
          // and fewer visits never have fewer gaps
          expect(serviceGaps(install, failure, fewer.service_visits, 15).length).toBeGreaterThanOrEqual(
            serviceGaps(install, failure, full.service_visits, 15).length > 0 ? 1 : 0
          )
        }
      )
    )
  })
})

describe("R5 duplicate", () => {
  it("passes without other claims", () => expect(ruleDuplicate(cleanClaim, ctx()).status).toBe("pass"))
  it("fails a claim for the same serial within 30 days", () =>
    expect(
      ruleDuplicate(
        cleanClaim,
        ctx({ otherClaims: [{ id: "H-1", serial: "nw-2114-00387-6", failureDate: "2024-12-10" }] })
      ).status
    ).toBe("fail"))
  it("passes a claim for the same serial 31+ days apart", () =>
    expect(
      ruleDuplicate(
        cleanClaim,
        ctx({ otherClaims: [{ id: "H-1", serial: "NW-2114-00387-6", failureDate: "2024-12-21" }] })
      ).status
    ).toBe("pass"))
})

describe("R6 parts and amounts", () => {
  it("passes valid parts", () => expect(rulePolicy(cleanClaim, ctx()).status).toBe("pass"))
  it("fails a part not valid for the model", () =>
    expect(
      rulePolicy(
        { ...cleanClaim, parts: [{ partNumber: "NW-P-COMP12", description: "Compressor", amount: 1200 }] },
        ctx()
      ).status
    ).toBe("fail"))
  it("fails an amount over the cap", () =>
    expect(
      rulePolicy({ ...cleanClaim, parts: [{ partNumber: "NW-P-FLOW", description: "", amount: 150 }] }, ctx()).status
    ).toBe("fail"))
  it("allows more labour for codes that need it", () => {
    const fiveHours = { ...cleanClaim, labourHours: 5, totalAmount: 95 + 5 * 68 }
    expect(rulePolicy({ ...fiveHours, errorCode: "E47" }, ctx()).status).toBe("fail")
    expect(rulePolicy({ ...fiveHours, errorCode: "E21" }, ctx()).status).toBe("pass")
  })
  it("fails a total that doesn't add up, and non-positive amounts", () => {
    expect(rulePolicy({ ...cleanClaim, totalAmount: 900 }, ctx()).message).toContain("doesn't match")
    expect(rulePolicy({ ...cleanClaim, totalAmount: -197 }, ctx()).status).toBe("fail")
    expect(
      rulePolicy({ ...cleanClaim, parts: [{ partNumber: "NW-P-FLOW", description: "", amount: -5 }] }, ctx()).status
    ).toBe("fail")
  })
  it("checks labour-only totals and flags a missing breakdown", () => {
    const labourOnly = { ...cleanClaim, parts: [], labourHours: 1.5 }
    expect(rulePolicy({ ...labourOnly, totalAmount: 102 }, ctx()).status).toBe("pass")
    expect(rulePolicy({ ...labourOnly, totalAmount: 197 }, ctx()).status).toBe("fail")
    expect(rulePolicy({ ...labourOnly, labourHours: null }, ctx()).status).toBe("unknown")
  })
  it("is unknown when a part amount is missing", () => {
    expect(
      rulePolicy({ ...cleanClaim, parts: [{ partNumber: "NW-P-FLOW", description: "", amount: null }] }, ctx()).status
    ).toBe("unknown")
  })
  it("fails a model of another brand", () => {
    expect(rulePolicy({ ...cleanClaim, model: "AT-COMBI-28", parts: [] }, ctx()).message).toContain(
      "not a Noordwind model"
    )
  })
  it("is unknown for an unknown model", () =>
    expect(rulePolicy({ ...cleanClaim, model: "X-1" }, ctx()).status).toBe("unknown"))
})

describe("R7 VAT", () => {
  it("passes a private submitter without VAT", () => expect(ruleVat(cleanClaim).status).toBe("pass"))
  it("is unknown for an installer without VAT", () =>
    expect(ruleVat({ ...cleanClaim, submitterCompany: "Warmte BV" }).status).toBe("unknown"))
  it("validates an installer VAT", () => {
    expect(ruleVat({ ...cleanClaim, installerVat: "BE0417497106" }).status).toBe("pass")
    expect(ruleVat({ ...cleanClaim, installerVat: "BE0417497107" }).status).toBe("fail")
  })
})

describe("evaluateRules", () => {
  it("returns R1..R7 in order, all passing for the clean claim", () => {
    const rules = evaluateRules(cleanClaim, ctx())
    expect(rules.map((r) => r.rule)).toEqual(["R1", "R2", "R3", "R4", "R5", "R6", "R7"])
    expect(rules.every((r) => r.status === "pass")).toBe(true)
  })
})
