/**
 * Pure formatting helpers shared by the pages. Times are passed in (`now`), so
 * views stay pure: the current time comes from a clock Subscription.
 */
import type { ClaimState, ClaimSummary, DecisionOutcome, RuleStatus, UserId } from "@claim-intake/domain"

export const userNames: Record<UserId, string> = { hanne: "Hanne", mathieu: "Mathieu", system: "System" }

export const stateLabels: Record<ClaimState, string> = {
  received: "Received",
  preparing: "Preparing",
  classifying: "Classifying",
  extracting: "Extracting",
  validating: "Validating",
  waiting_review: "Waiting for review",
  waiting_second_approval: "Waiting for 2nd approval",
  waiting_info: "Waiting for info",
  finalising: "Finalising",
  closed: "Closed",
  failed: "Failed"
}

export const decisionLabels: Record<DecisionOutcome, string> = {
  auto_approve: "Auto-approve",
  suggest_reject: "Suggest reject",
  review: "Review"
}

export const ruleStatusLabels: Record<RuleStatus, string> = { pass: "Pass", fail: "Fail", unknown: "Unknown" }

export const isProcessing = (state: ClaimState) =>
  state === "received" ||
  state === "preparing" ||
  state === "classifying" ||
  state === "extracting" ||
  state === "validating" ||
  state === "finalising"

/** "3h12m", "4m", "2d 3h". */
export const duration = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, "0")}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export const since = (iso: string, now: number) => duration(now - Date.parse(iso))

/** "waiting for review · 3h12m", or the plain state. */
export const workflowLabel = (summary: ClaimSummary, now: number): string => {
  const label = stateLabels[summary.state]
  if (summary.state === "closed" && summary.finalOutcome !== null) {
    return `Closed · ${summary.finalOutcome.replaceAll("_", " ")}`
  }
  return summary.waitingSince === null || now === 0 ? label : `${label} · ${since(summary.waitingSince, now)}`
}

export const deadlineLabel = (summary: ClaimSummary, now: number): string | null => {
  if (summary.nextDeadline === null || summary.nextDeadlineKind === null || now === 0) return null
  const left = Date.parse(summary.nextDeadline) - now
  return `${summary.nextDeadlineKind} in ${duration(left)}`
}

const eur = new Intl.NumberFormat("en-BE", { style: "currency", currency: "EUR" })
export const money = (amount: number | null) => (amount === null ? "—" : eur.format(amount))

const dateTime = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit"
})
export const when = (iso: string) => dateTime.format(new Date(iso))

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
export const clock = (iso: string) => time.format(new Date(iso))

export type ConfidenceLevel = "high" | "medium" | "low"
/** Green from 0.9, amber from the 0.8 policy threshold, red below. */
export const confidenceLevel = (c: number): ConfidenceLevel => (c >= 0.9 ? "high" : c >= 0.8 ? "medium" : "low")

export const roleLabel = (role: "handler" | "manager" | "system") => role

const dateOnly = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
/** "17 May 2021" for an ISO `YYYY-MM-DD`. */
export const longDate = (iso: string) => dateOnly.format(new Date(`${iso}T00:00:00Z`))
