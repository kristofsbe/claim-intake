import { Schema } from "effect"

export const DecisionOutcome = Schema.Literals(["auto_approve", "suggest_reject", "review"])
export type DecisionOutcome = typeof DecisionOutcome.Type

export const ReasonCode = Schema.Literals([
  "rule_failed",
  "rule_unknown",
  "out_of_warranty",
  "missing_field",
  "low_confidence",
  "low_document_confidence",
  "amount_over_auto_limit",
  "four_eyes_required"
])
export type ReasonCode = typeof ReasonCode.Type

export const DecisionReason = Schema.Struct({
  code: ReasonCode,
  /** Rule id or field path the reason is about, if any. */
  subject: Schema.NullOr(Schema.String),
  message: Schema.String
})
export type DecisionReason = typeof DecisionReason.Type

export const Decision = Schema.Struct({
  outcome: DecisionOutcome,
  reasons: Schema.Array(DecisionReason),
  /** Approving this claim needs a second approval by a manager (four-eyes). */
  requiresSecondApproval: Schema.Boolean
})
export type Decision = typeof Decision.Type

export const DecisionPolicy = Schema.Struct({
  autoApproveMaxAmount: Schema.Number,
  fourEyesAboveAmount: Schema.Number,
  fieldConfidenceThreshold: Schema.Number,
  documentConfidenceThreshold: Schema.Number
})
export type DecisionPolicy = typeof DecisionPolicy.Type

export const defaultPolicy: DecisionPolicy = {
  autoApproveMaxAmount: 500,
  fourEyesAboveAmount: 1500,
  fieldConfidenceThreshold: 0.8,
  documentConfidenceThreshold: 0.85
}
