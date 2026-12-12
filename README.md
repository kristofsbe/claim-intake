# Warranty claim intake

**A claims handler can check a repair bill against the original form, see why it needs approval and hand it to a manager without retyping the claim.**

Calora Services is a fictional Belgian heating contractor. Its warranty desk receives Dutch, French and English forms, letters and phone photos. The brief was to clear straightforward repairs quickly, flag gaps in warranty coverage and leave a record of who signed off on expensive work.

[Watch the 37-second walkthrough in HD](media/demo.mp4?raw=true) · [Inspect the original form](data/documents/doc-003.pdf) · [Run locally](#run-locally)

![Hanne checks the serial and total on a compressor claim. Mathieu gives the second approval. The timeline shows the approved case and email.](media/demo.gif)

The walkthrough uses the running app with a generated claim and recorded model responses. Postgres stands in for the CRM. Mailpit catches the email locally.

## Why a €2,180 claim needs two people

Hannah Morgan at Brussels Heat Solutions submits a claim for a noisy heat pump compressor in Overijse. The installer lists a replacement part at €1,840 and five hours at €68. The total is correct. **All seven checks pass, but the amount exceeds the €1,500 approval threshold.**

1. **Check the evidence.** Hanne opens the [upload result](media/upload.png) and selects the serial number. The viewer highlights `NW-2334-08259-7` on the form. She can compare the registered site and [verify the total](media/review.png) alongside the extracted fields. A correction reruns the checks and records the old and new values.
2. **Hand off the decision.** Hanne approves. The [claim stays open](media/four-eyes.png), the fields lock and her approval controls disappear. A different person with the warranty manager role must decide.
3. **Close the claim.** Mathieu approves. The workflow writes the case, sends an English confirmation to the local inbox and marks the claim [Approved](media/claims.png). Both decisions, the case reference and the email appear on the timeline. Payment is outside this workflow.

For smaller claims, the [decision policy](packages/domain/src/rules/Decide.ts) can approve up to **€500** when all checks pass and the document and required fields meet their confidence thresholds. If the total is unknown, approval also requires a manager’s second sign-off. A policy failure goes to a person, even when the system recommends rejection. If a document looks like an invoice or an appliance photo, a handler decides whether to process it as a claim.

## Run locally

From a fresh clone with Docker Compose v2, start the app and seed the fictional asset registry. No host Node installation or model key is needed.

```sh
LLM_MODE=replay docker compose up -d --build --wait
docker compose exec app node packages/server/scripts/seed.ts
```

Open [Upload](http://localhost:8200/upload) and choose [doc-003.pdf](data/documents/doc-003.pdf) from your checkout. Open the review as **Hanne**, approve, then switch **Acting as** to **Mathieu** and approve again. Check [Mailpit](http://localhost:8225) for the claim reference. Uploading the same bytes again links back to the existing claim.

For a mixed queue, use **Play demo** on the [claims page](http://localhost:8200). Leave a review open to see a reminder at 30 seconds, escalation at 90 seconds and a stale flag at three minutes. The team still has to decide. Stop the stack with `docker compose down`. The named volumes retain claims.

## Architecture

![Effect UI and the typed HTTP API feed a durable workflow. Postgres stores state and decisions. Document processing uses recorded model responses. Approval or rejection writes a local case before sending email via the outbox.](media/architecture.svg)

The app uses TypeScript and Effect across the browser, API and workflow. The [API contract](packages/domain/src/Api.ts) supplies the client and server types. Each claim gets its own [durable workflow](packages/server/src/workflow/ClaimWorkflow.ts). The [architecture notes](docs/architecture.md) cover the state transitions and recovery path.

| Design question | Implementation and tradeoff |
| --- | --- |
| Can a handler verify a model prediction? | [Document processing](packages/server/src/claims/DocumentProcessing.ts) reads the PDF text layer or runs local Tesseract OCR. [SourceLocator](packages/server/src/document/SourceLocator.ts) matches predictions to page coordinates. If it cannot locate a value, the UI has no box for it and confidence drops. |
| Who decides what qualifies? | Models classify documents and extract values. [Seven rules](packages/domain/src/rules/Rules.ts) check serial integrity, dates, registered site, warranty and service history, possible duplicates, repair costs and installer VAT. The API enforces [review permissions](packages/domain/src/rules/Permissions.ts). |
| What if a review spans a restart? | Postgres persists workflow progress and timers. A separate claims table lets the UI list work without replaying it. One decision per wait is stored before delivery, so the server can [resume an interrupted handoff](packages/server/src/claims/ClaimService.ts). |
| What if a process stops after writing the case? | The [local CRM](packages/server/src/crm/Crm.ts) keys cases by claim ID. The [email outbox](packages/server/src/mail/Outbox.ts) checks Mailpit for the message ID before retrying an interrupted send. This relies on a provider that can confirm acceptance. |

## How much work reaches a handler?

The [recorded comparison](packages/evals/reports/summary.md) uses 40 generated documents. Of those, 12 qualify for automatic approval and 28 require a person, including six non-claims. All three strategies routed those 28 to people. The main difference was how many of the 12 eligible claims also went to review.

| Extraction strategy | Eligible claims approved automatically | Extra reviews | Correct routing across all 40 | Estimated model cost per document |
| --- | ---: | ---: | ---: | ---: |
| [OCR + Haiku, default](packages/evals/reports/strategy-B.md) | 5 of 12 | 7 | 82.5% | $0.0014 |
| [OCR + Sonnet](packages/evals/reports/strategy-C.md) | 6 of 12 | 6 | 85.0% | $0.0088 |
| [Sonnet on page images](packages/evals/reports/strategy-A.md) | 9 of 12 | 3 | 92.5% | $0.0156 |

Vision saved four reviews compared with the default on this set. The cost estimates use recorded token counts and [model prices](packages/server/src/llm/Pricing.ts). They exclude infrastructure and staff time. Replay incurs no model charges. The sample is small and synthetic, and the locator was tuned on some of the same images.

See the [evaluation screen](media/evals.png), [method and failure cases](docs/evals.md) or compare predictions with the [annotated originals](http://localhost:8200/ground-truth) in the app.

## Verify the workflow

For host development use Node 24 or newer (CI uses 26), pnpm 12.26.0, Poppler, ImageMagick 7 and Tesseract with `nld`, `fra` and `eng`. Use a disposable local Postgres instance. The suites recreate their own test databases.

```sh
pnpm install --frozen-lockfile
docker compose up -d --wait postgres mailpit
pnpm test packages/server/test/workflow/claim-workflow.test.ts packages/server/test/kill/kill.test.ts
pnpm exec playwright install chromium
pnpm --filter @claim-intake/web e2e flows.spec.ts
pnpm eval --strategy B --subset smoke
```

The [workflow tests](packages/server/test/workflow/claim-workflow.test.ts) exercise timers, competing decisions, requests for information and second approvals. The [process restart tests](packages/server/test/kill/kill.test.ts) interrupt a real server during review, after case creation and after SMTP acceptance. The [browser tests](packages/web/e2e/flows.spec.ts) cover uploads, corrections, evidence and approvals against the built app.

Use `pnpm eval:all` to regenerate the strategy reports from recordings. With FFmpeg and Chromium installed, `pnpm media` recreates the walkthrough and screenshots using the dedicated `claims_media` database.

## Boundaries and production considerations

- Replay recognises the [recorded dataset](data/documents) by document hash. New documents require a configured live model and a review of data sharing, retention and cost. The demo accepts manual uploads and has no inbound mailbox.
- The user switcher simulates identities. A deployment needs authenticated users, server-derived roles and access controls for original documents, extracted data and audit history.
- The demo uses one workflow runner, local file storage and accelerated timers. Normal timers are 24 hours, 72 hours and five days. Validate recovery, retention and escalation ownership before running a shared queue.
- The local case stores document metadata. The [Salesforce and Dataverse adapters](docs/crm.md) use external IDs and attach documents in their respective CRMs. A rollout would also need a verified recipient policy and delivery tracking in place of Mailpit.

Related Calora projects include [support-triage](https://github.com/kristofsbe/support-triage) for inbound support email and [crm-mcp-gateway](https://github.com/kristofsbe/crm-mcp-gateway) for controlled CRM access. [MIT licence](LICENSE).
