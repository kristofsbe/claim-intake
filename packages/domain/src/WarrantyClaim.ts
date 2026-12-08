/**
 * What an intake document is, the warranty claim fields extracted from it,
 * and where on the page each value was found.
 *
 * Boxes are in normalised page coordinates: `x`, `y`, `width` and `height` are
 * fractions (0..1) of the page width and height, origin top-left. That keeps
 * them independent of render resolution, so the UI overlays them with
 * percentages and the generator, OCR and evals compare them directly.
 */
import { Schema } from "effect"
import { Language } from "./Registry.ts"

export const DocumentType = Schema.Literals(["claim_form", "invoice", "appliance_photo", "letter_claim", "other"])
export type DocumentType = typeof DocumentType.Type

export const isClaimDocument = (type: DocumentType) => type === "claim_form" || type === "letter_claim"

export const Classification = Schema.Struct({
  documentType: DocumentType,
  confidence: Schema.Number,
  reason: Schema.String
})
export type Classification = typeof Classification.Type

export const BBox = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number
})
export type BBox = typeof BBox.Type

export const FieldSource = Schema.Struct({
  /** 1-based page number. */
  page: Schema.Int,
  box: BBox,
  /** Mean OCR word confidence of the matched words, 0..1. */
  ocrConfidence: Schema.Number,
  /** How well the OCR text matched the extracted value, 0..1. */
  matchScore: Schema.Number
})
export type FieldSource = typeof FieldSource.Type

export const PartLine = Schema.Struct({
  partNumber: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  amount: Schema.NullOr(Schema.Number)
})
export type PartLine = typeof PartLine.Type

/** The scalar claim fields, in display order. */
export const scalarFields = [
  "submitterName",
  "submitterCompany",
  "submitterEmail",
  "submitterPhone",
  "submitterLanguage",
  "siteAddress",
  "brand",
  "model",
  "serialNumber",
  "installDate",
  "failureDate",
  "errorCode",
  "faultDescription",
  "installerName",
  "installerVat",
  "labourHours",
  "totalAmount",
  "invoiceNumber"
] as const
export type ScalarField = (typeof scalarFields)[number]

export const numericFields: ReadonlySet<ScalarField> = new Set(["labourHours", "totalAmount"])

/**
 * The extracted claim values. Every field is `null` when the document doesn't
 * contain it. Dates are ISO `YYYY-MM-DD`; amounts are EUR excl. VAT.
 */
export const WarrantyClaim = Schema.Struct({
  submitterName: Schema.NullOr(Schema.String),
  submitterCompany: Schema.NullOr(Schema.String),
  submitterEmail: Schema.NullOr(Schema.String),
  submitterPhone: Schema.NullOr(Schema.String),
  submitterLanguage: Schema.NullOr(Language),
  siteAddress: Schema.NullOr(Schema.String),
  brand: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  serialNumber: Schema.NullOr(Schema.String),
  installDate: Schema.NullOr(Schema.String),
  failureDate: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  faultDescription: Schema.NullOr(Schema.String),
  installerName: Schema.NullOr(Schema.String),
  installerVat: Schema.NullOr(Schema.String),
  parts: Schema.Array(PartLine),
  labourHours: Schema.NullOr(Schema.Number),
  totalAmount: Schema.NullOr(Schema.Number),
  invoiceNumber: Schema.NullOr(Schema.String)
})
export type WarrantyClaim = typeof WarrantyClaim.Type

export const emptyClaim: WarrantyClaim = {
  submitterName: null,
  submitterCompany: null,
  submitterEmail: null,
  submitterPhone: null,
  submitterLanguage: null,
  siteAddress: null,
  brand: null,
  model: null,
  serialNumber: null,
  installDate: null,
  failureDate: null,
  errorCode: null,
  faultDescription: null,
  installerName: null,
  installerVat: null,
  parts: [],
  labourHours: null,
  totalAmount: null,
  invoiceNumber: null
}

/**
 * Field paths address one value: a scalar field name, or
 * `parts.<index>.<partNumber|description|amount>` for a part line.
 */
export type FieldPath = ScalarField | `parts.${number}.${keyof PartLine}`

export const partFieldKeys = ["partNumber", "description", "amount"] as const

/** Every field path present in a claim, scalars first, then part lines. */
export const fieldPaths = (claim: WarrantyClaim): ReadonlyArray<FieldPath> => [
  ...scalarFields,
  ...claim.parts.flatMap((_, i) => partFieldKeys.map((k) => `parts.${i}.${k}` as const))
]

export const getFieldValue = (claim: WarrantyClaim, path: string): string | number | null => {
  const m = /^parts\.(\d+)\.(partNumber|description|amount)$/.exec(path)
  if (m) {
    const line = claim.parts[Number(m[1])]
    return line ? line[m[2] as keyof PartLine] : null
  }
  if ((scalarFields as ReadonlyArray<string>).includes(path)) {
    return claim[path as ScalarField]
  }
  return null
}

export const setFieldValue = (claim: WarrantyClaim, path: string, value: string | number | null): WarrantyClaim => {
  const m = /^parts\.(\d+)\.(partNumber|description|amount)$/.exec(path)
  if (m) {
    const index = Number(m[1])
    const key = m[2] as keyof PartLine
    const parts = claim.parts.map((line, i) =>
      i === index ? { ...line, [key]: key === "amount" ? toNumberOrNull(value) : toStringOrNull(value) } : line
    )
    return { ...claim, parts }
  }
  const field = path as ScalarField
  if (numericFields.has(field)) return { ...claim, [field]: toNumberOrNull(value) }
  if (field === "submitterLanguage") {
    const lang = value === "nl" || value === "fr" || value === "en" ? value : null
    return { ...claim, submitterLanguage: lang }
  }
  return { ...claim, [field]: toStringOrNull(value) }
}

const toNumberOrNull = (v: string | number | null): number | null => {
  if (v === null || v === "") return null
  const n = typeof v === "number" ? v : Number(String(v).replace(",", "."))
  return Number.isFinite(n) ? n : null
}
const toStringOrNull = (v: string | number | null): string | null => (v === null || v === "" ? null : String(v))

export const FieldEvidence = Schema.Struct({
  /** Combined confidence in the value, 0..1 (model + OCR + match). */
  confidence: Schema.Number,
  source: Schema.NullOr(FieldSource)
})
export type FieldEvidence = typeof FieldEvidence.Type

export const ExtractionStrategy = Schema.Literals(["A", "B", "C", "D"])
export type ExtractionStrategy = typeof ExtractionStrategy.Type

export const strategyLabels: Record<ExtractionStrategy, string> = {
  A: "Sonnet vision on page images",
  B: "OCR + Haiku on text",
  C: "OCR + Sonnet on text",
  D: "Gemini vision via OpenRouter"
}

/** The full result of extraction: values plus evidence keyed by field path. */
export const Extraction = Schema.Struct({
  strategy: ExtractionStrategy,
  values: WarrantyClaim,
  evidence: Schema.Record(Schema.String, FieldEvidence)
})
export type Extraction = typeof Extraction.Type

/** Fields that must be present with enough confidence for an auto-approval. */
export const requiredFields: ReadonlyArray<ScalarField> = [
  "submitterName",
  "siteAddress",
  "brand",
  "model",
  "serialNumber",
  "installDate",
  "failureDate",
  "totalAmount"
]

export const fieldLabels: Record<ScalarField, string> = {
  submitterName: "Name",
  submitterCompany: "Company",
  submitterEmail: "Email",
  submitterPhone: "Phone",
  submitterLanguage: "Language",
  siteAddress: "Site address",
  brand: "Brand",
  model: "Model",
  serialNumber: "Serial number",
  installDate: "Install date",
  failureDate: "Failure date",
  errorCode: "Error code",
  faultDescription: "Fault description",
  installerName: "Installer",
  installerVat: "Installer VAT",
  labourHours: "Labour hours",
  totalAmount: "Total claimed",
  invoiceNumber: "Invoice number"
}

export const fieldGroups: ReadonlyArray<{ readonly title: string; readonly fields: ReadonlyArray<ScalarField> }> = [
  {
    title: "Submitter",
    fields: [
      "submitterName",
      "submitterCompany",
      "submitterEmail",
      "submitterPhone",
      "submitterLanguage",
      "siteAddress"
    ]
  },
  { title: "Appliance", fields: ["brand", "model", "serialNumber", "errorCode", "faultDescription"] },
  { title: "Dates", fields: ["installDate", "failureDate"] },
  { title: "Installer", fields: ["installerName", "installerVat"] },
  { title: "Parts and amounts", fields: ["labourHours", "totalAmount", "invoiceNumber"] }
]

const partKeyLabels: Record<keyof PartLine, string> = {
  partNumber: "part number",
  description: "description",
  amount: "amount"
}

/** Human label for any field path, including part lines ("Part 2 amount"). */
export const fieldLabel = (path: string): string => {
  const m = /^parts\.(\d+|\*)\.(partNumber|description|amount)$/.exec(path)
  if (m) {
    const key = partKeyLabels[m[2] as keyof PartLine]
    return m[1] === "*" ? `Part ${key} (all lines)` : `Part ${Number(m[1]) + 1} ${key}`
  }
  return (fieldLabels as Record<string, string>)[path] ?? path
}
