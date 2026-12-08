# Architecture

## The claim lifecycle

```mermaid
stateDiagram-v2
  [*] --> received
  received --> classified: read (render, straighten, OCR) + classify
  classified --> waiting_triage: the model thinks it isn't a claim
  waiting_triage --> closed: a person confirms "not a claim"
  waiting_triage --> assessed: a person sends it on as a claim
  classified --> assessed: extract + locate + rules + decide
  assessed --> finalise: auto_approve
  assessed --> waiting_review: review / suggest_reject
  waiting_review --> waiting_info: request information (email)
  waiting_info --> waiting_review
  waiting_review --> waiting_second_approval: approve above €1,500
  waiting_second_approval --> finalise: approve by a different manager
  waiting_review --> finalise: approve up to €1,500 / reject
  waiting_second_approval --> finalise: reject
  finalise --> closed: CRM case (exactly once) + email (exactly once)
```

`ClaimWorkflow` ([source](../packages/server/src/workflow/ClaimWorkflow.ts)) is one [`effect/workflow`](https://effect.website) workflow per claim, on the cluster engine with Postgres as message and timer store (a single runner). Its steps are activities whose results are stored, so a restart resumes where the claim was.

## Waits and timers

Every time the workflow needs a person (triage, review, second approval, and the review again after a request for information), it opens a wait: a `DurableDeferred` that the API completes with the decision, raced against `DurableClock` timers. The timers wait for the person; they never decide:

```ts
const first = yield* raceTimer(wait, "remind", timers.reminderMs)   // decision or 24 h
if (first !== "timeout") return first
yield* step(`remind/${wait}`, acts.remind(claimId, wait))           // email the assignee
const second = yield* raceTimer(wait, "escalate", timers.escalationMs - timers.reminderMs)
// … escalate to the warranty manager at 72 h, mark stale at 5 days, then keep waiting
```

The 24 h / 72 h / 5 d clock starts again for each wait, so a claim that went back for information gets a fresh reminder and escalation. Demo mode (`DEMO_MODE=true`) scales them to 30 s / 90 s / 3 min. Four-eyes is a second, sequential wait in the same workflow; there are no child workflows (which avoids known engine issues with children awaiting approval).

Who may decide what is a pure function in the domain, [`canDecide`](../packages/domain/src/rules/Permissions.ts): triage actions only in triage, review actions only in reviews, a reason for rejections and information requests, and in the second-approval step a manager other than the first approver. The API enforces it; the UI uses it to explain why a button isn't there.

## Exactly once, across crashes

Workflow activities are at-least-once: after a crash an activity can run again. The two effects that must not repeat are handled explicitly:

- **CRM case**: created in an activity that commits in the same Postgres transaction as the engine's record that the activity finished, so a replay never creates a second case. The Dataverse and Salesforce adapters can't share that transaction; they upsert by the claim id as external id instead ([crm.md](crm.md)).
- **Email**: an outbox row per (claim, kind) with a deterministic Message-ID, marked before and after the SMTP send. If the process dies in between, the next attempt asks the mail server whether that Message-ID was accepted instead of sending again. In the demo that check uses Mailpit's search API; a production version would use the email provider's delivery API.

The `kill -9` tests kill a real server process while a claim waits, between the CRM case and the email, and right after the SMTP server accepted the email; each time the claim ends with one case and one email.

## Why the claims table mirrors workflow state

`claims` holds the current state, the open wait (`pending_wait`), its deadlines, the assignee and the first approver, all written by the workflow's activities. The engine's own state is opaque (it can say "suspended" or "complete", not "waiting for the second approval since 10:42"), and the API must list, filter and show claims without replaying workflows. So the workflow is the source of truth for *what happens next*, and the table is the read model for *where each claim is*. Decisions are recorded in `review_decisions` (one per wait, enforced by a unique key) before they are delivered to the workflow, and re-delivered on startup if a crash cut in between.

## One schema from the database to the UI

`packages/domain` holds the Schemas (`WarrantyClaim`, `FieldSource`, `RuleResult`, `Decision`, `ClaimDetail`, …), the pure rules, `decide`, `canDecide` and the `HttpApi` definition. The server implements that API and decodes its database rows with the same Schemas; the web app calls it through a client derived from the definition at compile time (`HttpApiClient` / `UiHttpApi`). Errors are part of the contract: `ClaimNotFound`, `ActionNotAllowed` and `InvalidUpload` arrive typed in the UI.

Kristof's other demo, `support-triage`, takes the other common route: a Python API whose OpenAPI spec generates the TypeScript types for the web app. Both work; this one removes the generation step and the drift it guards against.

## Documents to decisions

[`DocumentProcessing`](../packages/server/src/claims/DocumentProcessing.ts) is the whole path from a file to a decision, with no storage: render and straighten the pages (poppler, ImageMagick), OCR them (tesseract `nld+fra+eng`, or the PDF's text layer), classify, extract, locate each value on the page (SourceLocator), run R1–R7 and decide. The workflow's [`Pipeline`](../packages/server/src/claims/Pipeline.ts) runs those steps as activities and stores each result on the claim; the eval runner runs them back to back on the dataset.

Every model call goes through one gateway with cassettes: `live`, `record` (call and store), and `replay` (stored outputs only, the default; no key needed, and a document that wasn't recorded fails its extract step with a clear message). Recordings are keyed by model, prompt version, step, strategy and the document's hash.
