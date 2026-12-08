import { describe, expect, it } from "@effect/vitest"
import * as fc from "fast-check"
import { addMonths, addYears, daysBetween, formatIsoDate, parseIsoDate } from "../src/rules/Dates.ts"
import { addressMatches, tokenSetRatio } from "../src/rules/Fuzzy.ts"
import { checkSerial, fixDigitLookalikes, makeSerial, normaliseSerial } from "../src/rules/Serial.ts"
import { checkBelgianVat, makeBelgianVat } from "../src/rules/Vat.ts"
import { brand, catalog } from "./fixtures.ts"

const d = (s: string) => parseIsoDate(s)!

describe("dates", () => {
  it("parses strict ISO dates only", () => {
    expect(parseIsoDate("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29 })
    expect(parseIsoDate("2023-02-29")).toBeUndefined()
    expect(parseIsoDate("2023-13-01")).toBeUndefined()
    expect(parseIsoDate("12/03/2024")).toBeUndefined()
    expect(parseIsoDate(null)).toBeUndefined()
  })

  it("clamps month ends and handles leap years", () => {
    expect(formatIsoDate(addMonths(d("2024-01-31"), 1))).toBe("2024-02-29")
    expect(formatIsoDate(addMonths(d("2023-01-31"), 1))).toBe("2023-02-28")
    expect(formatIsoDate(addMonths(d("2024-03-31"), -1))).toBe("2024-02-29")
    expect(formatIsoDate(addYears(d("2024-02-29"), 1))).toBe("2025-02-28")
    expect(formatIsoDate(addYears(d("2024-02-29"), 4))).toBe("2028-02-29")
    expect(formatIsoDate(addMonths(d("2024-12-15"), 15))).toBe("2026-03-15")
    expect(formatIsoDate(addMonths(d("2000-02-29"), 12 * 100))).toBe("2100-02-28")
  })

  it("counts days across leap days", () => {
    expect(daysBetween(d("2024-02-28"), d("2024-03-01"))).toBe(2)
    expect(daysBetween(d("2023-02-28"), d("2023-03-01"))).toBe(1)
  })

  it("adding months never overshoots the target month", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1990, max: 2100 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: -240, max: 240 }),
        (y, m, day, n) => {
          const start = { year: y, month: m, day: Math.min(day, 28) }
          const out = addMonths(start, n)
          const months = out.year * 12 + out.month - (start.year * 12 + start.month)
          expect(months).toBe(n)
          expect(parseIsoDate(formatIsoDate(out))).toBeDefined()
        }
      )
    )
  })
})

describe("serial check characters", () => {
  it("accepts the documented examples", () => {
    expect(checkSerial(brand("noordwind"), "NW-2114-00387-6")._tag).toBe("Valid")
    expect(checkSerial(brand("ardenne_thermique"), "AT-LG-19004211-X")._tag).toBe("Valid")
    expect(checkSerial(brand("polderlucht"), "PL-2022-004417-4")._tag).toBe("Valid")
  })

  it("normalises spacing, case and dashes", () => {
    expect(normaliseSerial(" nw 2114 – 00387 - 6 ")).toBe("NW-2114-00387-6")
    expect(checkSerial(brand("noordwind"), "nw-2114-00387-6")._tag).toBe("Valid")
  })

  it("rejects a wrong check character and a wrong format", () => {
    expect(checkSerial(brand("noordwind"), "NW-2114-00387-5")).toMatchObject({ _tag: "BadCheck", expected: "6" })
    expect(checkSerial(brand("noordwind"), "AT-LG-19004211-X")._tag).toBe("BadFormat")
  })

  it("fixes letter/digit look-alikes in numeric groups only", () => {
    expect(fixDigitLookalikes("NW-2114-OO387-6")).toBe("NW-2114-00387-6")
    expect(fixDigitLookalikes("AT-LG-19OO42I1-X")).toBe("AT-LG-19004211-X")
  })

  const arbSerial = fc.oneof(
    fc
      .tuple(fc.integer({ min: 15, max: 26 }), fc.integer({ min: 1, max: 53 }), fc.integer({ min: 0, max: 99999 }))
      .map(([yy, ww, n]) => ({ brand: "noordwind", serial: makeSerial.noordwind(yy, ww, n) })),
    fc
      .tuple(
        fc.constantFrom("LG" as const, "NM" as const),
        fc.integer({ min: 10, max: 26 }),
        fc.integer({ min: 0, max: 999999 })
      )
      .map(([p, yy, n]) => ({ brand: "ardenne_thermique", serial: makeSerial.ardenne_thermique(p, yy, n) })),
    fc
      .tuple(fc.integer({ min: 2015, max: 2026 }), fc.integer({ min: 0, max: 999999 }))
      .map(([y, n]) => ({ brand: "polderlucht", serial: makeSerial.polderlucht(y, n) }))
  )

  it("every generated valid serial passes", () => {
    fc.assert(fc.property(arbSerial, ({ brand: b, serial }) => checkSerial(brand(b), serial)._tag === "Valid"))
  })

  it("a single-digit mutation fails", () => {
    fc.assert(
      fc.property(arbSerial, fc.nat(), fc.integer({ min: 1, max: 9 }), ({ brand: b, serial }, pick, delta) => {
        const digitPositions = [...serial].flatMap((c, i) => (/\d/.test(c) ? [i] : []))
        const pos = digitPositions[pick % digitPositions.length]!
        const mutated = serial.slice(0, pos) + String((Number(serial[pos]) + delta) % 10) + serial.slice(pos + 1)
        // Luhn and mod 11 catch every single-digit change. The letter-23 check
        // sums digit × position mod 23, which catches them too since
        // delta × position (1..8 × 1..9) is never a multiple of 23.
        return checkSerial(brand(b), mutated)._tag !== "Valid"
      })
    )
  })

  it("catalog has three brands with documented rules", () => {
    expect(catalog.brands.map((b) => b.serial.check_rule).sort()).toEqual(["luhn", "mod11", "weighted_letter23"])
  })
})

describe("Belgian VAT", () => {
  it("validates the mod-97 check", () => {
    expect(checkBelgianVat("BE0417497106")._tag).toBe("Valid")
    expect(checkBelgianVat("BE 0417.497.106")._tag).toBe("Valid")
    expect(checkBelgianVat("be0417497107")._tag).toBe("BadCheck")
    expect(checkBelgianVat("NL123456789B01")._tag).toBe("BadFormat")
    expect(checkBelgianVat("BE2417497106")._tag).toBe("BadFormat")
  })

  it("accepts every generated number and rejects single-digit changes", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 19_999_999 }),
        fc.integer({ min: 2, max: 9 }),
        fc.integer({ min: 1, max: 9 }),
        (body, pos, delta) => {
          const vat = makeBelgianVat(body)
          expect(checkBelgianVat(vat)._tag).toBe("Valid")
          const mutated = vat.slice(0, pos + 1) + String((Number(vat[pos + 1]) + delta) % 10) + vat.slice(pos + 2)
          expect(checkBelgianVat(mutated)._tag).not.toBe("Valid")
        }
      )
    )
  })
})

describe("fuzzy address matching", () => {
  it("matches the same address written differently", () => {
    expect(addressMatches("Kerkstr. 12, 9000 Gent", "Kerkstraat 12, 9000 Gent")).toBe(true)
    expect(addressMatches("kerkstraat 12 gent", "Kerkstraat 12, 9000 Gent")).toBe(true)
    expect(addressMatches("Rue de la Station 4, 4000 Liege", "Rue de la Station 4, 4000 Liège")).toBe(true)
    expect(addressMatches("Kerkstraaat 12, 9000 Gent", "Kerkstraat 12, 9000 Gent")).toBe(true)
  })

  it("rejects different addresses", () => {
    expect(addressMatches("Kerkstraat 12, 9050 Gent", "Kerkstraat 12, 9000 Gent")).toBe(false)
    expect(addressMatches("Molenweg 3, 2000 Antwerpen", "Kerkstraat 12, 9000 Gent")).toBe(false)
  })

  it("token-set ratio is symmetric and 1 for identical text", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        expect(tokenSetRatio(a, b)).toBeCloseTo(tokenSetRatio(b, a))
      })
    )
    expect(tokenSetRatio("Kerkstraat 12 Gent", "Gent Kerkstraat 12")).toBe(1)
  })
})
