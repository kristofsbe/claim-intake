import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DocumentsMeta, GroundTruth } from "@claim-intake/domain/GroundTruth"
import { formatSiteAddress, RegistryFiles } from "@claim-intake/domain/Registry"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { dataDir, loadCatalog } from "../src/catalog.ts"
import { isValidBeVat, isValidSerial } from "../src/checks.ts"
import { computeExpectedDecision, computeExpectedRules } from "../src/oracle.ts"

const docsDir = join(dataDir, "documents")
const catalog = loadCatalog()
const registry = {
  customers: [],
  sites: Schema.decodeUnknownSync(RegistryFiles.sites)(
    JSON.parse(readFileSync(`${dataDir}/registry/sites.json`, "utf8"))
  ),
  installers: Schema.decodeUnknownSync(RegistryFiles.installers)(
    JSON.parse(readFileSync(`${dataDir}/registry/installers.json`, "utf8"))
  ),
  assets: Schema.decodeUnknownSync(RegistryFiles.assets)(
    JSON.parse(readFileSync(`${dataDir}/registry/assets.json`, "utf8"))
  ),
  contracts: Schema.decodeUnknownSync(RegistryFiles.contracts)(
    JSON.parse(readFileSync(`${dataDir}/registry/contracts.json`, "utf8"))
  ),
  claims: Schema.decodeUnknownSync(RegistryFiles.claims)(
    JSON.parse(readFileSync(`${dataDir}/registry/claims.json`, "utf8"))
  )
}

const meta = Schema.decodeUnknownSync(DocumentsMeta)(JSON.parse(readFileSync(join(docsDir, "meta.json"), "utf8")))
const truthFiles = readdirSync(docsDir)
  .filter((f) => f.endsWith(".truth.json"))
  .sort()
const truths = truthFiles.map((f) =>
  Schema.decodeUnknownSync(GroundTruth)(JSON.parse(readFileSync(join(docsDir, f), "utf8")))
)
const claims = truths.filter((t) => t.values !== null)

/** Hard cases whose serial deliberately does not pass the brand check (or is absent). */
const serialExceptions = new Set(["missing_serial", "serial_check_digit_invalid"])

describe("documents", () => {
  it("has 40 documents, every truth file decodes and its document exists", () => {
    expect(truths.length).toBe(40)
    for (const t of truths) {
      expect(existsSync(join(docsDir, t.file)), t.file).toBe(true)
      expect(t.file.startsWith(t.id)).toBe(true)
    }
  })

  it("meta.json lists every document and exactly 8 smoke documents", () => {
    expect(typeof meta.reviewed_by_human).toBe("boolean")
    expect(meta.documents.map((d) => d.truth).sort()).toEqual(truthFiles)
    for (const d of meta.documents) {
      expect(existsSync(join(docsDir, d.file)), d.file).toBe(true)
      expect(truths.find((t) => t.id === d.id)?.file).toBe(d.file)
    }
    expect(meta.documents.filter((d) => d.smoke).length).toBe(8)
    const onDisk = readdirSync(docsDir)
      .filter((f) => f !== "meta.json" && !f.endsWith(".truth.json"))
      .sort()
    expect(onDisk).toEqual(meta.documents.map((d) => d.file).sort())
  })

  it("keeps every box inside the page", () => {
    for (const t of truths) {
      for (const [field, tb] of Object.entries(t.boxes)) {
        const { x, y, width, height } = tb.box
        const where = `${t.id} ${field}`
        expect(tb.page, where).toBeGreaterThanOrEqual(1)
        expect(tb.page, where).toBeLessThanOrEqual(t.pages)
        expect(x, where).toBeGreaterThanOrEqual(0)
        expect(y, where).toBeGreaterThanOrEqual(0)
        expect(width, where).toBeGreaterThan(0)
        expect(height, where).toBeGreaterThan(0)
        expect(x + width, where).toBeLessThanOrEqual(1 + 1e-9)
        expect(y + height, where).toBeLessThanOrEqual(1 + 1e-9)
      }
    }
  })

  it("marks boxes approximate exactly when a perspective warp was applied", () => {
    for (const t of truths) {
      for (const tb of Object.values(t.boxes)) expect(tb.approximate).toBe(t.degradation?.perspective === true)
    }
  })

  it("has 34 claims and 6 non-claims; non-claims carry no values, boxes or expectations", () => {
    expect(claims.length).toBe(34)
    for (const t of truths.filter((x) => x.values === null)) {
      expect(["invoice", "appliance_photo", "other"]).toContain(t.documentType)
      expect(t.expectedRules).toBeNull()
      expect(t.expectedDecision).toBeNull()
      expect(Object.keys(t.boxes)).toEqual([])
    }
  })

  it("uses valid serials on claims, except the deliberate hard cases", () => {
    for (const t of claims) {
      const serial = t.values!.serialNumber
      if (t.tags.some((tag) => serialExceptions.has(tag))) continue
      const brand = catalog.brands.find((b) => b.name === t.values!.brand)!
      expect(serial, t.id).not.toBeNull()
      expect(isValidSerial(brand, serial!), `${t.id} ${serial}`).toBe(true)
    }
  })

  it("prints valid installer VAT numbers, except the invalid-VAT case", () => {
    for (const t of claims) {
      const vat = t.values!.installerVat
      if (vat === null) continue
      expect(isValidBeVat(vat), `${t.id} ${vat}`).toBe(!t.tags.includes("invalid_vat"))
    }
  })

  it("keeps dates in range: received Sep–Nov 2026, failure before received", () => {
    for (const t of truths) {
      expect(t.receivedDate >= "2026-09-01" && t.receivedDate <= "2026-11-30", t.id).toBe(true)
      const failure = t.values?.failureDate
      if (failure) expect(failure < t.receivedDate, t.id).toBe(true)
    }
  })

  it("has clean claims consistent with the registry (site address and install date)", () => {
    for (const t of claims.filter((x) => x.expectedDecision === "auto_approve")) {
      const asset = registry.assets.find((a) => a.serial === t.values!.serialNumber)!
      const site = registry.sites.find((s) => s.id === asset.site_id)!
      expect(t.values!.siteAddress).toBe(formatSiteAddress(site))
      expect(t.values!.installDate).toBe(asset.install_date)
    }
  })

  it("has expected rules and decisions that still match the registry on disk", () => {
    for (const t of claims) {
      const rules = computeExpectedRules(catalog, registry, t.values!, t.receivedDate)
      expect(rules, t.id).toEqual(t.expectedRules)
      expect(computeExpectedDecision(rules, t.values!.totalAmount), t.id).toBe(t.expectedDecision)
    }
  })

  it("covers the demo and hard-case mix", () => {
    const demo = truths.filter((t) => t.tags.includes("demo"))
    expect(demo.length).toBe(8)
    expect(demo.filter((t) => t.expectedDecision === "auto_approve").length).toBe(2)
    expect(demo.some((t) => t.expectedDecision === "suggest_reject")).toBe(true)
    expect(demo.some((t) => t.values === null)).toBe(true)
    expect(demo.some((t) => t.tags.includes("four_eyes"))).toBe(true)
    const degraded = truths.filter((t) => t.degradation !== null).length
    expect(degraded).toBeGreaterThanOrEqual(10)
    expect(degraded).toBeLessThanOrEqual(14)
    for (const tag of [
      "missing_serial",
      "two_serials",
      "rotated_90",
      "serial_o0_confusion",
      "failure_before_install",
      "service_gap",
      "duplicate",
      "total_just_over_500",
      "four_eyes",
      "fr_form_filled_in_dutch",
      "prompt_injection",
      "unregistered_serial",
      "wrong_site_address",
      "handwritten"
    ]) {
      expect(
        truths.some((t) => t.tags.includes(tag)),
        tag
      ).toBe(true)
    }
    const fr = truths.find((t) => t.tags.includes("fr_form_filled_in_dutch"))!
    expect([fr.layout, fr.templateLanguage, fr.fillLanguage]).toEqual(["ardenne_form", "fr", "nl"])
  })
})
