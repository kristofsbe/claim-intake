/**
 * The decision policy. Pure: same inputs, same decision.
 *
 * - `auto_approve` only when every rule passes, every required field was
 *   extracted with enough confidence, the document type is certain enough and
 *   the total is within the auto-approval limit.
 * - Never auto-reject: out of warranty becomes `suggest_reject`, which still
 *   needs a human.
 * - Everything else goes to `review`, with reason codes.
 */
import type { Decision, DecisionPolicy, DecisionReason } from "../Decision.ts"
import { type RuleResult, ruleIds, ruleTitles } from "../RuleResult.ts"
import { type FieldEvidence, fieldLabels, getFieldValue, requiredFields, type WarrantyClaim } from "../WarrantyClaim.ts"

export interface DecideInput {
  readonly values: WarrantyClaim
  readonly evidence: Readonly<Record<string, FieldEvidence>>
  readonly rules: ReadonlyArray<RuleResult>
  readonly documentConfidence: number
  readonly policy: DecisionPolicy
}

/** Four-eyes: approving needs a manager's second approval above the limit, or when the amount is unknown. */
export const requiresSecondApproval = (total: number | null, policy: DecisionPolicy): boolean =>
  total === null || total > policy.fourEyesAboveAmount

export const decide = (input: DecideInput): Decision => {
  const { values, evidence, rules, documentConfidence, policy } = input
  const reasons: Array<DecisionReason> = []

  for (const r of rules) {
    if (r.status === "fail") {
      reasons.push({
        code: r.rule === "R4" ? "out_of_warranty" : "rule_failed",
        subject: r.rule,
        message: `${r.rule} ${ruleTitles[r.rule]}: ${r.message}`
      })
    } else if (r.status === "unknown") {
      reasons.push({ code: "rule_unknown", subject: r.rule, message: `${r.rule} ${ruleTitles[r.rule]}: ${r.message}` })
    }
  }

  for (const field of requiredFields) {
    if (getFieldValue(values, field) === null) {
      reasons.push({ code: "missing_field", subject: field, message: `${fieldLabels[field]} was not found.` })
      continue
    }
    const confidence = evidence[field]?.confidence ?? 0
    if (confidence < policy.fieldConfidenceThreshold) {
      reasons.push({
        code: "low_confidence",
        subject: field,
        message: `${fieldLabels[field]} extracted with confidence ${confidence.toFixed(2)} (< ${policy.fieldConfidenceThreshold}).`
      })
    }
  }

  if (documentConfidence < policy.documentConfidenceThreshold) {
    reasons.push({
      code: "low_document_confidence",
      subject: null,
      message: `Document type confidence ${documentConfidence.toFixed(2)} (< ${policy.documentConfidenceThreshold}).`
    })
  }

  const total = values.totalAmount
  if (total !== null && total > policy.autoApproveMaxAmount) {
    reasons.push({
      code: "amount_over_auto_limit",
      subject: "totalAmount",
      message: `Total €${total.toFixed(2)} is above the €${policy.autoApproveMaxAmount} auto-approval limit.`
    })
  }

  const fourEyes = requiresSecondApproval(total, policy)
  if (fourEyes) {
    reasons.push({
      code: "four_eyes_required",
      subject: "totalAmount",
      message:
        total === null
          ? "Total unknown: an approval needs a second approval by a manager."
          : `Total above €${policy.fourEyesAboveAmount}: an approval needs a second approval by a manager.`
    })
  }

  // Every rule must have run: a missing result never counts as a pass.
  for (const id of ruleIds) {
    if (!rules.some((r) => r.rule === id)) {
      reasons.push({ code: "rule_unknown", subject: id, message: `${id} ${ruleTitles[id]}: not evaluated.` })
    }
  }

  const outOfWarranty = rules.some((r) => r.rule === "R4" && r.status === "fail")
  const blocking = reasons.filter((r) => r.code !== "four_eyes_required")
  const outcome = outOfWarranty ? "suggest_reject" : blocking.length === 0 && !fourEyes ? "auto_approve" : "review"

  return { outcome, reasons, requiresSecondApproval: fourEyes }
}
