/**
 * Who may decide what, and when. Pure: the API enforces it and the UI uses it
 * to explain why an action isn't available.
 *
 * - Triage waits (the model thought it isn't a claim) take `not_a_claim` or
 *   `process_as_claim`; review waits take approve / reject / request info.
 * - A rejection needs a reason; a request for information says what's needed.
 * - Four-eyes: in the second-approval step every decision belongs to a
 *   manager who didn't give the first approval.
 */
import { type ClaimState, type ReviewAction, roleOf, type UserId } from "../Claim.ts"

export interface DecisionAttempt {
  readonly state: ClaimState
  readonly action: ReviewAction
  readonly actor: UserId
  readonly reason: string | null
  readonly firstApprovalBy: UserId | null
}

export type Permission = { readonly _tag: "Allowed" } | { readonly _tag: "Denied"; readonly message: string }

const allowed: Permission = { _tag: "Allowed" }
const deny = (message: string): Permission => ({ _tag: "Denied", message })

const triageActions: ReadonlyArray<ReviewAction> = ["not_a_claim", "process_as_claim"]
const reviewActions: ReadonlyArray<ReviewAction> = ["approve", "reject", "request_info"]

export const isDecisionState = (state: ClaimState) =>
  state === "waiting_triage" ||
  state === "waiting_review" ||
  state === "waiting_second_approval" ||
  state === "waiting_info"

export const canDecide = (a: DecisionAttempt): Permission => {
  if (!isDecisionState(a.state)) return deny("This claim is not waiting for a decision.")
  if (a.actor === "system") return deny("Decisions need a person.")
  const actions = a.state === "waiting_triage" ? triageActions : reviewActions
  if (!actions.includes(a.action)) {
    return deny(
      a.state === "waiting_triage"
        ? "First confirm whether this document is a claim."
        : "This claim waits for a review decision (approve, reject or request information)."
    )
  }
  const reason = a.reason?.trim() ?? ""
  if (a.action === "reject" && reason === "") return deny("A rejection needs a reason.")
  if (a.action === "request_info" && reason === "") return deny("Say what information is needed.")
  if (a.state === "waiting_second_approval") {
    if (roleOf(a.actor) !== "manager") return deny("The second approval step needs a warranty manager.")
    if (a.actor === a.firstApprovalBy) {
      return deny("Four-eyes: the second step must be decided by a different person than the first approver.")
    }
  }
  return allowed
}

/** Fields can be corrected only while a review is open (not during the second approval: both approvers see the same data). */
export const canEdit = (state: ClaimState) => state === "waiting_review" || state === "waiting_info"
