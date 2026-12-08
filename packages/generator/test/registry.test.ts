import { readFileSync } from "node:fs"
import { RegistryFiles } from "@claim-intake/domain/Registry"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { dataDir, loadCatalog } from "../src/catalog.ts"
import { isValidBeVat, isValidSerial } from "../src/checks.ts"
import { addMonths } from "../src/dates.ts"

const catalog = loadCatalog()
const read = <K extends keyof typeof RegistryFiles>(name: K) =>
  Schema.decodeUnknownSync(RegistryFiles[name])(JSON.parse(readFileSync(`${dataDir}/registry/${name}.json`, "utf8")))

const customers = read("customers")
const sites = read("sites")
const installers = read("installers")
const assets = read("assets")
const contracts = read("contracts")
const claims = read("claims")

describe("registry", () => {
  it("has the expected sizes", () => {
    expect(customers.length).toBe(80)
    expect(installers.length).toBe(12)
    expect(assets.length).toBe(120)
    expect(claims.length).toBe(25)
    expect(sites.length).toBeGreaterThanOrEqual(customers.length)
    expect(new Set(customers.map((c) => c.language))).toEqual(new Set(["nl", "fr", "en"]))
  })

  it("uses unique ids and serials and valid references", () => {
    for (const list of [customers, sites, installers, assets, contracts, claims]) {
      expect(new Set(list.map((r) => r.id)).size).toBe(list.length)
    }
    expect(new Set(assets.map((a) => a.serial)).size).toBe(assets.length)
    const customerIds = new Set(customers.map((c) => c.id))
    const siteIds = new Set(sites.map((s) => s.id))
    const installerIds = new Set(installers.map((i) => i.id))
    const assetIds = new Set(assets.map((a) => a.id))
    for (const s of sites) expect(customerIds.has(s.customer_id)).toBe(true)
    for (const a of assets) {
      expect(siteIds.has(a.site_id)).toBe(true)
      if (a.installer_id !== null) expect(installerIds.has(a.installer_id)).toBe(true)
    }
    for (const c of contracts) expect(assetIds.has(c.asset_id)).toBe(true)
    expect(new Set(contracts.map((c) => c.asset_id)).size).toBe(contracts.length)
  })

  it("gives every installer a valid BE VAT number", () => {
    for (const i of installers) expect(isValidBeVat(i.vat), `${i.company} ${i.vat}`).toBe(true)
  })

  it("only contains serials that pass their brand's check", () => {
    for (const a of assets) {
      const brand = catalog.brands.find((b) => b.id === a.brand)!
      expect(isValidSerial(brand, a.serial), a.serial).toBe(true)
    }
    const known = new Set(assets.map((a) => a.serial))
    for (const c of claims) expect(known.has(c.serial), c.serial).toBe(true)
  })

  it("installs between 2015 and 2025, never before the model launched", () => {
    for (const a of assets) {
      const model = catalog.models.find((m) => m.code === a.model)!
      expect(model.brand).toBe(a.brand)
      const year = Number(a.install_date.slice(0, 4))
      expect(year).toBeGreaterThanOrEqual(Math.max(2015, model.launched))
      expect(year).toBeLessThanOrEqual(2025)
    }
  })

  it("has ascending service visits after install, and some contracts with a gap over 15 months", () => {
    let withGap = 0
    for (const c of contracts) {
      const asset = assets.find((a) => a.id === c.asset_id)!
      const visits = c.service_visits
      expect([...visits].sort()).toEqual(visits)
      if (visits[0] !== undefined) expect(visits[0] > asset.install_date).toBe(true)
      if (visits.some((v, i) => i > 0 && v > addMonths(visits[i - 1]!, 15))) withGap++
    }
    expect(withGap).toBeGreaterThan(0)
  })
})
