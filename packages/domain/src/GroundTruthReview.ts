/**
 * Ground-truth review: the dataset viewer and labelling screen. Read
 * endpoints are always on; writes only when the server runs with
 * LABEL_EDITING=true (development).
 */
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { DecisionOutcome } from "./Decision.ts"
import { GroundTruth, Layout } from "./GroundTruth.ts"
import { Language } from "./Registry.ts"
import { ExpectedRules } from "./RuleResult.ts"
import { BBox, DocumentType, WarrantyClaim } from "./WarrantyClaim.ts"

export const GroundTruthSummary = Schema.Struct({
  id: Schema.String,
  file: Schema.String,
  mediaType: Schema.String,
  pages: Schema.Int,
  documentType: DocumentType,
  layout: Layout,
  templateLanguage: Language,
  fillLanguage: Language,
  degraded: Schema.Boolean,
  handwritten: Schema.Boolean,
  expectedDecision: Schema.NullOr(DecisionOutcome),
  tags: Schema.Array(Schema.String),
  reviewed: Schema.Boolean,
  reviewedAt: Schema.NullOr(Schema.String)
})
export type GroundTruthSummary = typeof GroundTruthSummary.Type

export const GroundTruthList = Schema.Struct({
  documents: Schema.Array(GroundTruthSummary),
  reviewed: Schema.Int,
  total: Schema.Int,
  /** `reviewed_by_human` in data/documents/meta.json: true once every document is reviewed. */
  allReviewed: Schema.Boolean,
  labelEditing: Schema.Boolean
})
export type GroundTruthList = typeof GroundTruthList.Type

export const FieldChange = Schema.Struct({
  path: Schema.String,
  before: Schema.Unknown,
  after: Schema.Unknown
})
export type FieldChange = typeof FieldChange.Type

export const ReviewEntry = Schema.Struct({
  at: Schema.String,
  action: Schema.Literals(["confirm", "edit"]),
  changes: Schema.Array(FieldChange)
})
export type ReviewEntry = typeof ReviewEntry.Type

/** The sidecar next to each truth file: `<id>.review.json`. */
export const ReviewSidecar = Schema.Struct({
  reviewed_by_human: Schema.Boolean,
  reviewed_at: Schema.NullOr(Schema.String),
  history: Schema.Array(ReviewEntry)
})
export type ReviewSidecar = typeof ReviewSidecar.Type

export const LocatedBox = Schema.Struct({ page: Schema.Int, box: BBox })
export type LocatedBox = typeof LocatedBox.Type

/**
 * What one evaluated system produced for this document: the key-free OCR +
 * locator report (values are the ground truth, only boxes are located) or a
 * strategy run (extracted values and their located boxes).
 */
export const Comparison = Schema.Struct({
  source: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(["ocr_boxes", "strategy"]),
  synthetic: Schema.Boolean,
  runAt: Schema.String,
  /** Extracted values; null for the OCR report (it locates the true values). */
  values: Schema.NullOr(WarrantyClaim),
  boxes: Schema.Record(Schema.String, Schema.NullOr(LocatedBox)),
  predictedType: Schema.NullOr(Schema.String),
  decision: Schema.NullOr(Schema.String),
  rules: Schema.NullOr(Schema.Array(Schema.Struct({ rule: Schema.String, status: Schema.String }))),
  error: Schema.NullOr(Schema.String)
})
export type Comparison = typeof Comparison.Type

export const GroundTruthPage = Schema.Struct({ page: Schema.Int, width: Schema.Int, height: Schema.Int })

export const GroundTruthDetail = Schema.Struct({
  truth: GroundTruth,
  reviewed: Schema.Boolean,
  reviewedAt: Schema.NullOr(Schema.String),
  history: Schema.Array(ReviewEntry),
  pages: Schema.Array(GroundTruthPage),
  comparisons: Schema.Array(Comparison),
  /** Previous and next document ids in dataset order (for j/k). */
  previous: Schema.NullOr(Schema.String),
  next: Schema.NullOr(Schema.String),
  labelEditing: Schema.Boolean
})
export type GroundTruthDetail = typeof GroundTruthDetail.Type

export const SaveGroundTruth = Schema.Struct({
  documentType: DocumentType,
  values: Schema.NullOr(WarrantyClaim),
  expectedRules: Schema.NullOr(ExpectedRules),
  expectedDecision: Schema.NullOr(DecisionOutcome)
})
export type SaveGroundTruth = typeof SaveGroundTruth.Type

export class GroundTruthNotFound extends Schema.TaggedError<GroundTruthNotFound>()(
  "GroundTruthNotFound",
  { id: Schema.String },
  { httpApiStatus: 404 }
) {}

export class LabelEditingDisabled extends Schema.TaggedError<LabelEditingDisabled>()(
  "LabelEditingDisabled",
  { message: Schema.String },
  { httpApiStatus: 403 }
) {}

export class InvalidGroundTruth extends Schema.TaggedError<InvalidGroundTruth>()(
  "InvalidGroundTruth",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}

export class GroundTruthGroup extends HttpApiGroup.make("groundTruth")
  .add(
    HttpApiEndpoint.get("list", "/", { success: GroundTruthList }),
    HttpApiEndpoint.get("get", "/:id", {
      params: { id: Schema.String },
      success: GroundTruthDetail,
      error: GroundTruthNotFound
    }),
    HttpApiEndpoint.put("save", "/:id", {
      params: { id: Schema.String },
      payload: SaveGroundTruth,
      success: GroundTruthDetail,
      error: [GroundTruthNotFound, LabelEditingDisabled, InvalidGroundTruth]
    }),
    HttpApiEndpoint.post("confirm", "/:id/confirm", {
      params: { id: Schema.String },
      success: GroundTruthDetail,
      error: [GroundTruthNotFound, LabelEditingDisabled]
    })
  )
  .prefix("/v1/ground-truth") {}

/** Original page images of a dataset document (outside the typed API). */
export const groundTruthPagePath = (id: string, page: number) =>
  `/v1/ground-truth/${encodeURIComponent(id)}/pages/${page}.png`
