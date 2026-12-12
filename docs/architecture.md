# Architecture

## The claim lifecycle

![Local replay architecture](../media/architecture.svg)

[ClaimWorkflow](../packages/server/src/workflow/ClaimWorkflow.ts) runs once per claim ID using [Effect](https://effect.website) and a single cluster runner. Postgres stores activity results, pending decisions and timers. The diagram shows the main decision paths. A failed processing step or exhausted finalisation retries can also put a claim in `failed` with an error on its timeline.

```mermaid
stateDiagram-v2
  [*] --> received
  received --> classified: read and classify
  classified --> waiting_triage: possible non-claim
  waiting_triage --> closed: reviewer confirms non-claim
  waiting_triage --> assessed: reviewer requests extraction
  classified --> assessed: extract and check
  assessed --> finalise: auto-approve
  assessed --> waiting_review: review or suggested rejection
  waiting_review --> waiting_info: request information
  waiting_info --> waiting_info: request more information
  waiting_review --> waiting_second_approval: approve above €1,500 or total unknown
  waiting_info --> waiting_second_approval: approve above €1,500 or total unknown
  waiting_second_approval --> waiting_info: request information and clear first approval
  waiting_review --> finalise: approve up to €1,500 or reject
  waiting_info --> finalise: approve up to €1,500 or reject
  waiting_second_approval --> finalise: a manager other than the first approver decides
  finalise --> closed: write case and handle notification
  closed --> [*]
```

## Waits and timers

For each review step, a `DurableDeferred` receives the decision from the API. It races a series of `DurableClock` timers. The first reminder goes to the assignee after 24 hours, escalation goes to a warranty manager after 72 hours and the claim becomes stale after five days. It stays open until a person decides. Demo mode scales the intervals to 30 seconds, 90 seconds and three minutes.

A request for information starts a fresh wait. The handler records any corrections and decides when enough information has arrived. There is no automatic ingestion of replies. If the manager requests information during second approval, the workflow clears the first approval so any changed figures go through review again.

[Review permissions](../packages/domain/src/rules/Permissions.ts) apply to the API and UI. Rejections and information requests need a reason. During second approval the fields are locked and the decision requires a manager other than the first approver. These checks use the actor selected in the demo. Production identities would need to come from an authenticated session.

## Recovery after a crash

An activity may run again before the engine records that it finished. Two steps affect other systems.

- The [Postgres CRM adapter](../packages/server/src/crm/Crm.ts) writes the case in the same transaction as the workflow activity result. The claim ID is also the primary key. [Dataverse and Salesforce](crm.md) use the claim ID as an external key for upserts because they cannot share the transaction.
- The [outbox](../packages/server/src/mail/Outbox.ts) stores one message per claim and notification kind with a deterministic Message-ID. If a send was attempted but never marked complete, the next attempt checks Mailpit for that ID. A production provider would need reliable acceptance records or idempotent sends. SMTP acceptance alone cannot establish inbox delivery. If no valid recipient is available, the workflow logs the missing address and closes the claim without sending a decision email.

The [process restart tests](../packages/server/test/kill/kill.test.ts) interrupt a real server while a review waits, after case creation and after SMTP acceptance. Each scenario checks for one local case and one decision email in Mailpit.

## Why the claims table mirrors workflow state

The engine knows whether a workflow is suspended. The claims desk needs to know which manager is responsible and when the next reminder is due. Workflow activities therefore update `claims` with the current state, pending wait, deadlines, assignee and first approver. That lets the API list and filter the queue without replaying workflows.

[ClaimService](../packages/server/src/claims/ClaimService.ts) records decisions in `review_decisions` before delivering them to the workflow. A unique key on claim and wait lets only one decision win. At startup, recovery resends recorded decisions whose waits are still pending.

## One contract from the API to the UI

[The domain package](../packages/domain/src) contains the schemas, policy and HTTP contract. The server implements the contract and decodes claim rows with the domain schemas. The web app derives a typed client from that same definition. A denied action arrives as an `ActionNotAllowed` error the review screen can display.

## Documents to decisions

[DocumentProcessing](../packages/server/src/claims/DocumentProcessing.ts) renders and straightens pages with Poppler and ImageMagick, reads PDF text or runs Tesseract with Dutch, French and English language data, then classifies, extracts, locates values and applies the rules. [Pipeline](../packages/server/src/claims/Pipeline.ts) stores the intermediate results as the workflow progresses. The evaluation runner uses the same processing functions with the generated registry and each fixture’s receipt date.

The [model gateway](../packages/server/src/llm/LlmGateway.ts) defaults to `replay`. A recording is keyed by model, prompt version, step, strategy and document hash. Missing recordings fail the relevant step with a message. The gateway never falls back to a live call in replay mode. Both `live` and `record` can send data to the provider and incur charges.
