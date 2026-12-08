/**
 * Reference data and the real domain rules for the stub: the catalogue
 * (`data/*.json`) and the asset registry (`data/registry/*.json`), so
 * corrections and re-validation run the same R1–R7 and `decide` as the server.
 *
 * When the registry files are missing, `evaluate` returns `undefined` and the
 * stub keeps the rule results it already has.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  BrandsFile,
  type Catalog,
  type Decision,
  decide,
  defaultPolicy,
  type Extraction,
  evaluateRules,
  ModelsFile,
  type OtherClaim,
  PartsFile,
  type Registry,
  RegistryFiles,
  type RuleResult,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Schema } from "effect"

export const dataDir = join(import.meta.dirname, "..", "..", "..", "..", "data")

const read = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"))

const load = (): { readonly catalog: Catalog; readonly registry: Registry } | undefined => {
  try {
    const catalog: Catalog = {
      brands: Schema.decodeUnknownSync(BrandsFile)(read(join(dataDir, "brands.json"))).brands,
      models: Schema.decodeUnknownSync(ModelsFile)(read(join(dataDir, "models.json"))).models,
      parts: Schema.decodeUnknownSync(PartsFile)(read(join(dataDir, "parts.json"))).parts
    }
    const file = <K extends keyof typeof RegistryFiles>(name: K) =>
      Schema.decodeUnknownSync(RegistryFiles[name])(read(join(dataDir, "registry", `${name}.json`))) as Registry[K]
    const registry: Registry = {
      customers: file("customers"),
      sites: file("sites"),
      installers: file("installers"),
      assets: file("assets"),
      contracts: file("contracts"),
      claims: file("claims")
    }
    return { catalog, registry }
  } catch (error) {
    console.warn(`stub: reference data not loaded (${String(error).slice(0, 120)}); rules stay as they are`)
    return undefined
  }
}

const reference = load()

export const historicalClaims: ReadonlyArray<OtherClaim> =
  reference?.registry.claims.map((c) => ({ id: c.id, serial: c.serial, failureDate: c.failure_date })) ?? []

/** R1–R7 with the domain rules, or `undefined` without reference data. */
export const evaluate = (
  values: WarrantyClaim,
  receivedDate: string,
  otherClaims: ReadonlyArray<OtherClaim>
): ReadonlyArray<RuleResult> | undefined =>
  reference === undefined
    ? undefined
    : evaluateRules(values, { ...reference, receivedDate, otherClaims: [...historicalClaims, ...otherClaims] })

export const decideFor = (
  extraction: Extraction,
  rules: ReadonlyArray<RuleResult>,
  documentConfidence: number
): Decision =>
  decide({
    values: extraction.values,
    evidence: extraction.evidence,
    rules,
    documentConfidence,
    policy: defaultPolicy
  })
