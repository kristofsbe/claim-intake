/**
 * Pure formatting helpers shared by the pages. Times are passed in (`now`), so
 * views stay pure: the current time comes from a clock Subscription.
 */
import {
  type ClaimState,
  type ClaimSummary,
  type DecisionOutcome,
  type DocumentType,
  defaultPolicy,
  type FinalOutcome,
  type Layout,
  type RuleStatus
} from "@claim-intake/domain"

export const stateLabels: Record<ClaimState, string> = {
  received: "Received",
  preparing: "Preparing",
  classifying: "Classifying",
  extracting: "Extracting",
  validating: "Validating",
  waiting_triage: "Waiting for triage",
  waiting_review: "Waiting for review",
  waiting_second_approval: "Waiting for second approval",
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

export const outcomeLabels: Record<FinalOutcome, string> = {
  approved: "Approved",
  rejected: "Rejected",
  not_a_claim: "Not a claim"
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

/** "Waiting for review · 3h12m", "Approved", or the plain state. */
export const workflowLabel = (summary: ClaimSummary, now: number): string => {
  if (summary.state === "closed" && summary.finalOutcome !== null) return outcomeLabels[summary.finalOutcome]
  const label = stateLabels[summary.state]
  return summary.waitingSince === null || now === 0 ? label : `${label} · ${since(summary.waitingSince, now)}`
}

export type Tone = "ok" | "warn" | "bad" | "info" | "muted"

/** The colour of a claim's state: running, waiting, approved, rejected or not a claim. */
export const stateTone = (s: ClaimSummary): Tone =>
  s.state === "closed"
    ? s.finalOutcome === "approved"
      ? "ok"
      : s.finalOutcome === "rejected"
        ? "bad"
        : "muted"
    : s.state === "failed"
      ? "bad"
      : isProcessing(s.state)
        ? "info"
        : "warn"

const deadlineVerbs: Record<NonNullable<ClaimSummary["nextDeadlineKind"]>, readonly [string, string]> = {
  reminder: ["Reminder in", "Reminder due"],
  escalation: ["Escalates in", "Escalation due"],
  stale: ["Goes stale in", "Stale check due"]
}

/** "Reminder in 1h13m", or null when nothing is scheduled. */
export const deadlineLabel = (summary: ClaimSummary, now: number): string | null => {
  if (summary.nextDeadline === null || summary.nextDeadlineKind === null || now === 0) return null
  const left = Date.parse(summary.nextDeadline) - now
  const [soon, due] = deadlineVerbs[summary.nextDeadlineKind]
  return left <= 0 ? due : `${soon} ${duration(left)}`
}

/** The words before a live countdown: "Reminder in", "Escalates in", "Goes stale in". */
export const deadlineLead = (kind: NonNullable<ClaimSummary["nextDeadlineKind"]>, overdue: boolean) =>
  deadlineVerbs[kind][overdue ? 1 : 0]

/** "1h 59m 58s", "4m 03s", "12s": a countdown that changes every second. */
export const countdown = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(total / 86_400)
  const h = Math.floor((total % 86_400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, "0")
  if (d > 0) return `${d}d ${h}h ${pad(m)}m`
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`
  if (m > 0) return `${m}m ${pad(s)}s`
  return `${s}s`
}

/** "just now", "4 min ago", "3 h ago", "2 d ago". */
export const relative = (iso: string, now: number): string => {
  if (now === 0) return ""
  const secs = Math.round((now - Date.parse(iso)) / 1000)
  if (secs < 45) return "just now"
  const minutes = Math.round(secs / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}

/** "12.5%", or "—" for a missing metric. */
export const pct = (n: number | null, digits = 1) => (n === null ? "—" : `${(n * 100).toFixed(digits)}%`)
export const usd = (n: number | null, digits = 4) => (n === null ? "—" : `$${n.toFixed(digits)}`)
export const seconds = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(1)} s`)

/** "412 KB", "3.4 MB". */
export const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

const eur = new Intl.NumberFormat("en-BE", { style: "currency", currency: "EUR" })
export const money = (amount: number | null) => (amount === null ? "—" : eur.format(amount))
const wholeEur = new Intl.NumberFormat("en-BE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 })
/** "€1,500": policy limits. */
export const euros = (amount: number) => wholeEur.format(amount)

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
/** Green from 0.9, amber from the policy's field-confidence threshold, red below. */
export const confidenceLevel = (c: number): ConfidenceLevel =>
  c >= 0.9 ? "high" : c >= defaultPolicy.fieldConfidenceThreshold ? "medium" : "low"

export const roleLabel = (role: "handler" | "manager" | "system") =>
  role === "handler" ? "claims handler" : role === "manager" ? "manager" : "system"

const dateOnly = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
/** "17 May 2021" for an ISO `YYYY-MM-DD`. */
export const longDate = (iso: string) => dateOnly.format(new Date(`${iso}T00:00:00Z`))

export const documentTypeLabels: Record<DocumentType, string> = {
  claim_form: "Claim form",
  letter_claim: "Letter claim",
  invoice: "Invoice",
  appliance_photo: "Appliance photo",
  other: "Other"
}

export const layoutLabels: Record<Layout, string> = {
  noordwind_form: "Noordwind form",
  ardenne_form: "Ardenne form",
  generic_installer_form: "Installer form",
  letter: "Letter",
  invoice: "Invoice",
  appliance_photo: "Photo",
  unrelated_letter: "Unrelated letter"
}

/** "NL" or "FR form, NL fill". */
export const languageLabel = (template: string, fill: string) =>
  template === fill ? template.toUpperCase() : `${template.toUpperCase()} form, ${fill.toUpperCase()} fill`

/** A claim field's value for display: amounts in euros, hours, long dates, "—" when empty. */
export const fieldValueText = (path: string, value: string | number | null): string => {
  if (value === null) return "—"
  if (typeof value === "number") return path === "labourHours" ? `${value} h` : money(value)
  if (path === "submitterLanguage") return value.toUpperCase()
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return longDate(value)
  return value
}
