import { Schema } from "effect"

export const RuleId = Schema.Literals(["R1", "R2", "R3", "R4", "R5", "R6", "R7"])
export type RuleId = typeof RuleId.Type

export const ruleIds: ReadonlyArray<RuleId> = ["R1", "R2", "R3", "R4", "R5", "R6", "R7"]

export const ruleTitles: Record<RuleId, string> = {
  R1: "Serial number format and check digit",
  R2: "Dates are plausible",
  R3: "Asset registered at the claimant's site",
  R4: "In warranty",
  R5: "Not a duplicate",
  R6: "Parts and amounts within policy",
  R7: "Installer VAT number"
}

export const RuleStatus = Schema.Literals(["pass", "fail", "unknown"])
export type RuleStatus = typeof RuleStatus.Type

export const RuleResult = Schema.Struct({
  rule: RuleId,
  status: RuleStatus,
  message: Schema.String,
  /** Field paths the rule looked at, so the UI can badge them. */
  fields: Schema.Array(Schema.String)
})
export type RuleResult = typeof RuleResult.Type

export const ExpectedRules = Schema.Struct({
  R1: RuleStatus,
  R2: RuleStatus,
  R3: RuleStatus,
  R4: RuleStatus,
  R5: RuleStatus,
  R6: RuleStatus,
  R7: RuleStatus
})
export type ExpectedRules = typeof ExpectedRules.Type
