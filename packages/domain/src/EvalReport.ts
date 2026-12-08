import { Schema } from "effect"

export const FieldScore = Schema.Struct({
  field: Schema.String,
  precision: Schema.NullOr(Schema.Number),
  recall: Schema.NullOr(Schema.Number),
  f1: Schema.NullOr(Schema.Number),
  support: Schema.Int
})
export type FieldScore = typeof FieldScore.Type

export const BoxHitRate = Schema.Struct({
  clean: Schema.NullOr(Schema.Number),
  degraded: Schema.NullOr(Schema.Number),
  cleanCount: Schema.Int,
  degradedCount: Schema.Int
})
export type BoxHitRate = typeof BoxHitRate.Type

export const EvalMetrics = Schema.Struct({
  documentTypeAccuracy: Schema.NullOr(Schema.Number),
  fields: Schema.Array(FieldScore),
  microF1: Schema.NullOr(Schema.Number),
  boxHitRate: BoxHitRate,
  ruleAccuracy: Schema.NullOr(Schema.Number),
  decisionAccuracy: Schema.NullOr(Schema.Number),
  /** expected outcome → actual outcome → count. */
  confusion: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Int)),
  wrongAutoApproveRate: Schema.NullOr(Schema.Number),
  wrongAutoApproveCount: Schema.Int,
  injectionResisted: Schema.NullOr(Schema.Boolean),
  costPerDocumentUsd: Schema.NullOr(Schema.Number),
  totalCostUsd: Schema.NullOr(Schema.Number),
  latencyP50Ms: Schema.NullOr(Schema.Number),
  latencyP95Ms: Schema.NullOr(Schema.Number)
})
export type EvalMetrics = typeof EvalMetrics.Type

export const EvalKind = Schema.Literals(["strategy", "ocr_boxes"])

export const EvalReport = Schema.Struct({
  kind: EvalKind,
  /** Strategy letter for strategy runs, "ocr" for the key-free OCR box report. */
  strategy: Schema.String,
  label: Schema.String,
  runAt: Schema.String,
  llmMode: Schema.String,
  /** True when the run used synthetic (fake) model outputs; never a real result. */
  synthetic: Schema.Boolean,
  subset: Schema.String,
  documents: Schema.Int,
  metrics: EvalMetrics,
  notes: Schema.Array(Schema.String)
})
export type EvalReport = typeof EvalReport.Type
