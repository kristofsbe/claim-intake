import { describe, expect, it } from "vitest"
import { loadCatalog } from "../src/catalog.ts"
import { isValidBeVat, isValidSerial, makeBeVat, makeSerial } from "../src/checks.ts"
import { applyHomography, solveHomography } from "../src/degrade.ts"

const catalog = loadCatalog()

describe("serial check characters", () => {
  it("accepts the documented example of every brand", () => {
    for (const brand of catalog.brands) expect(isValidSerial(brand, brand.serial.example), brand.id).toBe(true)
  })

  it("rejects a wrong check character and another brand's format", () => {
    const nw = catalog.brands.find((b) => b.id === "noordwind")!
    const at = catalog.brands.find((b) => b.id === "ardenne_thermique")!
    expect(isValidSerial(nw, "NW-2114-00387-5")).toBe(false)
    expect(isValidSerial(at, "NW-2114-00387-6")).toBe(false)
  })

  it("builds serials that validate", () => {
    const nw = catalog.brands.find((b) => b.id === "noordwind")!
    const pl = catalog.brands.find((b) => b.id === "polderlucht")!
    expect(makeSerial("noordwind", { year: "21", week: "14", sequence: "00387" })).toBe("NW-2114-00387-6")
    expect(makeSerial("ardenne_thermique", { year: "19", plant: "LG", sequence: "004211" })).toBe("AT-LG-19004211-X")
    expect(makeSerial("polderlucht", { year: "2022", sequence: "004417" })).toBe("PL-2022-004417-4")
    expect(isValidSerial(nw, makeSerial("noordwind", { year: "24", week: "52", sequence: "12345" }))).toBe(true)
    expect(isValidSerial(pl, makeSerial("polderlucht", { year: "2025", sequence: "000001" }))).toBe(true)
  })
})

describe("Belgian VAT numbers", () => {
  it("applies the mod-97 rule", () => {
    expect(isValidBeVat(makeBeVat("04123456"))).toBe(true)
    expect(isValidBeVat("BE0412345614")).toBe(true)
    expect(isValidBeVat("BE0412345641")).toBe(false)
    expect(isValidBeVat("BE412345614")).toBe(false)
  })
})

describe("homography", () => {
  it("maps the four control points exactly", () => {
    const src = [
      [0, 0],
      [100, 0],
      [100, 200],
      [0, 200]
    ] as const
    const dst = [
      [10, 5],
      [95, 12],
      [110, 190],
      [-4, 205]
    ] as const
    const h = solveHomography(src, dst)
    src.forEach((p, i) => {
      const [x, y] = applyHomography(h, p)
      expect(x).toBeCloseTo(dst[i]![0], 6)
      expect(y).toBeCloseTo(dst[i]![1], 6)
    })
  })
})
