/**
 * A claim as the API and UI see it: its workflow state, the extraction, the
 * rule results, the decision and the audit timeline.
 */
import { Schema } from "effect"
import { Decision, DecisionOutcome } from "./Decision.ts"
import { RuleResult } from "./RuleResult.ts"
import { Classification, Extraction } from "./WarrantyClaim.ts"

export const ClaimId = Schema.String.pipe(Schema.brand("ClaimId"))
export type ClaimId = typeof ClaimId.Type

export const UserId = Schema.Literals(["hanne", "mathieu", "sofie", "system"])
export type UserId = typeof UserId.Type

export const Role = Schema.Literals(["handler", "manager", "system"])
export type Role = typeof Role.Type

export const DemoUser = Schema.Struct({ id: UserId, name: Schema.String, role: Role })
export type DemoUser = typeof DemoUser.Type

/**
 * Demo users. Two managers, so a four-eyes claim never gets stuck when a
 * manager gave the first approval.
 */
export const demoUsers: ReadonlyArray<DemoUser> = [
  { id: "hanne", name: "Hanne", role: "handler" },
  { id: "mathieu", name: "Mathieu", role: "manager" },
  { id: "sofie", name: "Sofie", role: "manager" }
]

export const roleOf = (user: UserId): Role =>
  user === "system" ? "system" : user === "mathieu" || user === "sofie" ? "manager" : "handler"

export const displayName = (user: UserId | null): string =>
  user === null ? "nobody" : user === "system" ? "System" : (demoUsers.find((u) => u.id === user)?.name ?? user)

export const ClaimState = Schema.Literals([
  "received",
  "preparing",
  "classifying",
  "extracting",
  "validating",
  /** Classified as not a claim: a person confirms that or processes it as a claim. */
  "waiting_triage",
  "waiting_review",
  "waiting_second_approval",
  "waiting_info",
  "finalising",
  "closed",
  "failed"
])
export type ClaimState = typeof ClaimState.Type

export const FinalOutcome = Schema.Literals(["approved", "rejected", "not_a_claim"])
export type FinalOutcome = typeof FinalOutcome.Type

export const ClaimFlags = Schema.Struct({
  reminded: Schema.Boolean,
  escalated: Schema.Boolean,
  stale: Schema.Boolean
})
export type ClaimFlags = typeof ClaimFlags.Type

export const ClaimSummary = Schema.Struct({
  id: ClaimId,
  receivedAt: Schema.String,
  fileName: Schema.String,
  submitterName: Schema.NullOr(Schema.String),
  brand: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  totalAmount: Schema.NullOr(Schema.Number),
  decision: Schema.NullOr(DecisionOutcome),
  state: ClaimState,
  flags: ClaimFlags,
  /** When the current wait started (ISO), if waiting. */
  waitingSince: Schema.NullOr(Schema.String),
  /** Next reminder / escalation / stale deadline (ISO), if waiting. */
  nextDeadline: Schema.NullOr(Schema.String),
  nextDeadlineKind: Schema.NullOr(Schema.Literals(["reminder", "escalation", "stale"])),
  assignee: Schema.NullOr(UserId),
  finalOutcome: Schema.NullOr(FinalOutcome)
})
export type ClaimSummary = typeof ClaimSummary.Type

export const PageInfo = Schema.Struct({
  page: Schema.Int,
  width: Schema.Int,
  height: Schema.Int
})
export type PageInfo = typeof PageInfo.Type

export const TimelineKind = Schema.Literals([
  "received",
  "step",
  "ai_call",
  "rules",
  "decision",
  "wait_started",
  "reminder_sent",
  "escalated",
  "stale",
  "human_action",
  "correction",
  "crm_case",
  "email",
  "closed",
  "error"
])
export type TimelineKind = typeof TimelineKind.Type

export const AiCallInfo = Schema.Struct({
  model: Schema.String,
  promptVersion: Schema.String,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  costUsd: Schema.Number,
  latencyMs: Schema.Number,
  mode: Schema.String
})
export type AiCallInfo = typeof AiCallInfo.Type

export const TimelineEvent = Schema.Struct({
  id: Schema.Number,
  at: Schema.String,
  kind: TimelineKind,
  title: Schema.String,
  detail: Schema.String,
  actor: Schema.NullOr(UserId),
  ai: Schema.NullOr(AiCallInfo)
})
export type TimelineEvent = typeof TimelineEvent.Type

export const Correction = Schema.Struct({
  at: Schema.String,
  actor: UserId,
  path: Schema.String,
  before: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  after: Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))
})
export type Correction = typeof Correction.Type

export const ClaimDetail = Schema.Struct({
  summary: ClaimSummary,
  mediaType: Schema.String,
  sha256: Schema.String,
  pages: Schema.Array(PageInfo),
  classification: Schema.NullOr(Classification),
  extraction: Schema.NullOr(Extraction),
  rules: Schema.Array(RuleResult),
  decision: Schema.NullOr(Decision),
  firstApprovalBy: Schema.NullOr(UserId),
  closeReason: Schema.NullOr(Schema.String),
  crmCaseId: Schema.NullOr(Schema.String),
  corrections: Schema.Array(Correction),
  timeline: Schema.Array(TimelineEvent),
  totalCostUsd: Schema.Number
})
export type ClaimDetail = typeof ClaimDetail.Type

/**
 * What a person can decide. `not_a_claim` / `process_as_claim` answer a
 * triage wait (the model thought the document isn't a claim); the others
 * answer a review or second-approval wait.
 */
export const ReviewAction = Schema.Literals(["approve", "reject", "request_info", "not_a_claim", "process_as_claim"])
export type ReviewAction = typeof ReviewAction.Type

/** What a reviewer decided, as stored in the workflow's durable deferred. */
export const ReviewDecision = Schema.Struct({
  action: ReviewAction,
  actor: UserId,
  reason: Schema.NullOr(Schema.String),
  at: Schema.String
})
export type ReviewDecision = typeof ReviewDecision.Type

export class ClaimNotFound extends Schema.TaggedError<ClaimNotFound>()(
  "ClaimNotFound",
  { id: Schema.String },
  { httpApiStatus: 404 }
) {}

export class InvalidUpload extends Schema.TaggedError<InvalidUpload>()(
  "InvalidUpload",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}

export class ActionNotAllowed extends Schema.TaggedError<ActionNotAllowed>()(
  "ActionNotAllowed",
  { message: Schema.String },
  { httpApiStatus: 409 }
) {}
