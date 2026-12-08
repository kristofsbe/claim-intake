/**
 * Brand, model and parts catalogue. The JSON files in `data/` are decoded
 * with these schemas, so the field names follow the shared snake_case files.
 */
import { Schema } from "effect"

export const BrandId = Schema.Literals(["noordwind", "ardenne_thermique", "polderlucht"])
export type BrandId = typeof BrandId.Type

export const CheckRule = Schema.Literals(["mod11", "weighted_letter23", "luhn"])
export type CheckRule = typeof CheckRule.Type

export const SerialRule = Schema.Struct({
  format: Schema.String,
  regex: Schema.String,
  check_rule: CheckRule,
  check_rule_doc: Schema.String,
  example: Schema.String
})
export type SerialRule = typeof SerialRule.Type

export const ClaimPolicy = Schema.Struct({
  base_years: Schema.Number,
  extended_years: Schema.Number,
  extension_condition: Schema.String,
  max_service_gap_months: Schema.Number,
  default_max_labour_hours: Schema.Number,
  /** Hourly labour rate the warranty reimburses, EUR excl. VAT. */
  labour_rate_eur: Schema.Number
})
export type ClaimPolicy = typeof ClaimPolicy.Type

export const ErrorCode = Schema.Struct({
  code: Schema.String,
  title: Schema.String,
  severity: Schema.String,
  max_labour_hours: Schema.Number
})
export type ErrorCode = typeof ErrorCode.Type

export const BrandModel = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  kind: Schema.String,
  launched: Schema.Number
})
export type BrandModel = typeof BrandModel.Type

export const Brand = Schema.Struct({
  id: BrandId,
  name: Schema.String,
  product_type: Schema.String,
  serial: SerialRule,
  claim_policy: ClaimPolicy,
  models: Schema.Array(BrandModel),
  error_codes: Schema.Array(ErrorCode)
})
export type Brand = typeof Brand.Type

export const BrandsFile = Schema.Struct({ brands: Schema.Array(Brand) })

export const Model = Schema.Struct({
  code: Schema.String,
  brand: BrandId,
  name: Schema.String,
  kind: Schema.String,
  launched: Schema.Number,
  parts: Schema.Array(Schema.String)
})
export type Model = typeof Model.Type

export const ModelsFile = Schema.Struct({ models: Schema.Array(Model) })

export const Part = Schema.Struct({
  part_number: Schema.String,
  description: Schema.String,
  brand: BrandId,
  models: Schema.Array(Schema.String),
  max_amount: Schema.Number
})
export type Part = typeof Part.Type

export const PartsFile = Schema.Struct({ parts: Schema.Array(Part) })

export interface Catalog {
  readonly brands: ReadonlyArray<Brand>
  readonly models: ReadonlyArray<Model>
  readonly parts: ReadonlyArray<Part>
}

const normalise = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")

/** Resolves a free-text brand name ("Ardenne Thermique", "NOORDWIND") to a brand. */
export const findBrand = (catalog: Catalog, name: string | null): Brand | undefined => {
  if (name === null) return undefined
  const n = normalise(name)
  if (n === "") return undefined
  return catalog.brands.find((b) => normalise(b.id) === n || normalise(b.name) === n || n.startsWith(normalise(b.name)))
}

/** Resolves a model code or model name to a model. */
export const findModel = (catalog: Catalog, text: string | null): Model | undefined => {
  if (text === null) return undefined
  const n = normalise(text)
  if (n === "") return undefined
  return (
    catalog.models.find((m) => normalise(m.code) === n) ??
    catalog.models.find((m) => normalise(m.name) === n) ??
    catalog.models.find((m) => n.includes(normalise(m.code)))
  )
}
