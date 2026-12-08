/**
 * Ground truth for one generated intake document, written by the generator
 * next to the document in `data/documents/`.
 */
import { Schema } from "effect"
import { DecisionOutcome } from "./Decision.ts"
import { IsoDate, Language } from "./Registry.ts"
import { ExpectedRules } from "./RuleResult.ts"
import { BBox, DocumentType, WarrantyClaim } from "./WarrantyClaim.ts"

export const Layout = Schema.Literals([
  "noordwind_form",
  "ardenne_form",
  "generic_installer_form",
  "letter",
  "invoice",
  "appliance_photo",
  "unrelated_letter"
])
export type Layout = typeof Layout.Type

export const Degradation = Schema.Struct({
  rotationDeg: Schema.Number,
  perspective: Schema.Boolean,
  shadow: Schema.Boolean,
  blur: Schema.Number,
  jpegQuality: Schema.NullOr(Schema.Number),
  lowContrast: Schema.Boolean
})
export type Degradation = typeof Degradation.Type

export const TruthBox = Schema.Struct({
  page: Schema.Int,
  box: BBox,
  /** True when the box went through a warp and is only approximately right. */
  approximate: Schema.Boolean
})
export type TruthBox = typeof TruthBox.Type

export const GroundTruth = Schema.Struct({
  id: Schema.String,
  /** File name inside data/documents/. */
  file: Schema.String,
  mediaType: Schema.Literals(["application/pdf", "image/png", "image/jpeg"]),
  pages: Schema.Int,
  documentType: DocumentType,
  layout: Layout,
  /** Language the form/letter template is printed in. */
  templateLanguage: Language,
  /** Language the values were filled in (differs for the "FR form filled in Dutch" case). */
  fillLanguage: Language,
  handwritten: Schema.Boolean,
  degradation: Schema.NullOr(Degradation),
  receivedDate: IsoDate,
  /** Ground-truth values; `null` for non-claim documents. */
  values: Schema.NullOr(WarrantyClaim),
  /** Ground-truth box per field path; only fields that are on the page. */
  boxes: Schema.Record(Schema.String, TruthBox),
  expectedRules: Schema.NullOr(ExpectedRules),
  expectedDecision: Schema.NullOr(DecisionOutcome),
  /** Short machine tags for the hard cases this document exercises. */
  tags: Schema.Array(Schema.String),
  notes: Schema.String
})
export type GroundTruth = typeof GroundTruth.Type

export const DocumentsMeta = Schema.Struct({
  generator_version: Schema.String,
  generated_at: Schema.String,
  reviewed_by_human: Schema.Boolean,
  documents: Schema.Array(
    Schema.Struct({ id: Schema.String, file: Schema.String, truth: Schema.String, smoke: Schema.Boolean })
  )
})
export type DocumentsMeta = typeof DocumentsMeta.Type
