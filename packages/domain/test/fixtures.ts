import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"
import { BrandsFile, type Catalog, ModelsFile, PartsFile } from "../src/Catalog.ts"
import type { Registry } from "../src/Registry.ts"
import type { RuleContext } from "../src/rules/Rules.ts"
import { emptyClaim, type WarrantyClaim } from "../src/WarrantyClaim.ts"

const dataDir = fileURLToPath(new URL("../../../data/", import.meta.url))
const readJson = (name: string): unknown => JSON.parse(readFileSync(dataDir + name, "utf8"))

export const catalog: Catalog = {
  brands: Schema.decodeUnknownSync(BrandsFile)(readJson("brands.json")).brands,
  models: Schema.decodeUnknownSync(ModelsFile)(readJson("models.json")).models,
  parts: Schema.decodeUnknownSync(PartsFile)(readJson("parts.json")).parts
}

export const brand = (id: string) => catalog.brands.find((b) => b.id === id)!

export const registry: Registry = {
  customers: [{ id: "C1", name: "An Peeters", email: "an@peeters.example", phone: "+32 470 00 00 01", language: "nl" }],
  sites: [
    { id: "S1", customer_id: "C1", street: "Kerkstraat 12", postal_code: "9000", city: "Gent" },
    { id: "S2", customer_id: "C1", street: "Rue de la Station 4", postal_code: "4000", city: "Liège" }
  ],
  installers: [],
  assets: [
    // In base warranty for failures before 2025-03-01.
    {
      id: "A1",
      serial: "NW-2114-00387-6",
      brand: "noordwind",
      model: "NW-AQ6",
      site_id: "S1",
      install_date: "2020-03-01",
      installer_id: null
    },
    // Ardenne, installed 2019: base 2 y, extended 5 y with contract.
    {
      id: "A2",
      serial: "AT-LG-19004211-X",
      brand: "ardenne_thermique",
      model: "AT-COMBI-28",
      site_id: "S2",
      install_date: "2019-05-10",
      installer_id: null
    },
    {
      id: "A3",
      serial: "AT-NM-18000001-C",
      brand: "ardenne_thermique",
      model: "AT-CONDENSA-24",
      site_id: "S2",
      install_date: "2018-01-15",
      installer_id: null
    }
  ],
  contracts: [
    {
      id: "K2",
      asset_id: "A2",
      start_date: "2019-05-10",
      end_date: null,
      service_visits: ["2020-04-20", "2021-04-15", "2022-04-10", "2023-04-02"]
    },
    // A gap from 2019-12-01 to 2021-06-01 (18 months).
    {
      id: "K3",
      asset_id: "A3",
      start_date: "2018-01-15",
      end_date: null,
      service_visits: ["2018-12-01", "2019-12-01", "2021-06-01", "2022-06-01"]
    }
  ],
  claims: []
}

export const ctx = (over: Partial<RuleContext> = {}): RuleContext => ({
  catalog,
  registry,
  receivedDate: "2026-10-15",
  otherClaims: [],
  ...over
})

/** A clean, valid Noordwind claim that passes every rule. */
export const cleanClaim: WarrantyClaim = {
  ...emptyClaim,
  submitterName: "An Peeters",
  submitterEmail: "an@peeters.example",
  submitterLanguage: "nl",
  siteAddress: "Kerkstraat 12, 9000 Gent",
  brand: "Noordwind",
  model: "NW-AQ6",
  serialNumber: "NW-2114-00387-6",
  installDate: "2020-03-01",
  failureDate: "2024-11-20",
  errorCode: "E47",
  faultDescription: "Flow sensor defect, no water flow.",
  parts: [{ partNumber: "NW-P-FLOW", description: "Flow sensor", amount: 95 }],
  labourHours: 1.5,
  totalAmount: 197, // 95 + 1.5 h × €68
  invoiceNumber: "INV-2024-1120"
}
