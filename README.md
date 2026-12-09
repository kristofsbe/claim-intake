# claim-intake

**Warranty-claim document intake in TypeScript with Effect — local OCR, vision and text models, durable human-review workflows, and CRM integration.**

Claims arrive as PDFs, scans, and phone photos. The pipeline extracts each field, highlights its source box on the page, checks the asset registry and warranty rules, and auto-approves only clean claims up to €500. Everything else waits for a person on a workflow that survives restarts, sends reminders, escalates, and enforces four-eyes approval.

![Demo: claims arrive, the review screen highlights the source of each field, a reminder and an escalation fire, a manager gives the second approval](media/demo.gif)

## Eval results

First recorded run on **40 documents** (34 claims, 6 non-claims; [docs/evals.md](docs/evals.md)):

| Strategy | Wrong auto-approve | Decision acc. | Field F1 | Box hit clean / photos and scans | Cost / doc |
|---|---|---|---|---|---|
| A · Sonnet vision on the pages | **0 of 28** | 92.5% | 99.7% | 99.8% / 96.5% | $0.016 |
| B · OCR + Haiku (default) | **0 of 28** | 82.5% | 97.7% | 99.8% / 97.5% | $0.001 |
| C · OCR + Sonnet | **0 of 28** | 85.0% | 97.9% | 99.8% / 97.5% | $0.009 |

- **Zero wrong auto-approvals.** Every miss sent a clean claim to a person instead of approving it (phone photos, an O/0 serial the model flagged, or the wrong person taken as submitter); none went the other way. Recording all three strategies on all 40 documents cost $0.98.
- **Source boxes without a model:** **99.8%** on clean documents, **96.6%** on photos and scans (OCR + `SourceLocator` vs. the generator's ground-truth boxes, IoU ≥ 0.5, 680 boxes). The photo number was tuned on the same 9 photos, so expect lower on new ones.

## Quick start

```bash
docker compose up -d --build   # Postgres, Mailpit and the app (API + web UI + OCR tools)
pnpm install && pnpm seed      # load the asset registry
open http://localhost:8200     # press "Play demo"
```

- **No API key needed:** runs in `replay` mode (shown in the header) using recorded outputs in `cassettes/recorded/` for the 40 dataset documents.
- **Own documents:** set `ANTHROPIC_API_KEY` and `LLM_MODE=live`.
- **Mail and users:** mail lands in Mailpit at <http://localhost:8225>. The user switcher acts as Hanne (claims handler) or Mathieu / Sofie (warranty managers).

## How it works

_Calora Services_ (fictional) installs and maintains heat pumps, boilers, and ventilation in Belgium. Installers and customers send warranty claims in Dutch, French, or English on three claim forms or as a letter. By hand, a handler retypes every field and checks whether the serial is real, registered at that address, still under warranty (requiring annual contract services), and not a duplicate.

| Stage | What happens |
|---|---|
| **Classify** | Claim form, claim letter, invoice, appliance photo, or other. Non-claims still go to a person for triage; nothing closes on the model's word. |
| **Extract** | 18 fields plus part lines, each with **the page and box where it was found** and a confidence score. |
| **Validate** | Seven pure rules: serial check digit (R1), dates (R2), registered at this site (R3), warranty coverage with the extension only when no annual service was skipped (R4), duplicates (R5), parts and amounts (R6), and installer VAT number (R7). |
| **Decide** | `auto_approve` only if every rule passes, every required field is confident, and total ≤ €500. Never auto-rejects: out-of-warranty claims become `suggest_reject` for a person. |
| **Wait** | Durable workflow waits for a person: reminder at 24 h, escalation to the warranty manager at 72 h, `stale` at 5 days (timers never decide). Approvals above €1,500 need a second, different manager. |
| **Finish** | Writes exactly one CRM case and sends one email to the submitter in their language, even across crashes. |
| **Audit** | Logs every step, AI call (model, prompt version, tokens, cost), rule result, correction, and decision on the claim's timeline. |

![Review screen: the page with a highlighted box per field, the fields with confidence and rule badges, rules R1–R7, the decision and the timeline](media/review.png)

## Start here

Four files carry the design; read them in order:

1. [`packages/domain/src/rules/Decide.ts`](packages/domain/src/rules/Decide.ts) — decision policy (pure function).
2. [`packages/domain/src/rules/Rules.ts`](packages/domain/src/rules/Rules.ts) — rules R1–R7 (pure functions over the claim and registry).
3. [`packages/server/src/workflow/ClaimWorkflow.ts`](packages/server/src/workflow/ClaimWorkflow.ts) — claim lifecycle as one durable workflow.
4. [`packages/server/src/claims/DocumentProcessing.ts`](packages/server/src/claims/DocumentProcessing.ts) (with [`Pipeline.ts`](packages/server/src/claims/Pipeline.ts)) — document to decision, shared by the workflow and evals.

```mermaid
flowchart LR
  UI[web · Effect UI] -- client derived from the same HttpApi --> API[server · HttpApi]
  API --> WF[[ClaimWorkflow<br/>durable, one per claim]]
  WF --> DP[DocumentProcessing<br/>OCR → classify → extract → locate → rules → decide]
  WF --> CRM[CRM case]
  WF --> Mail[email outbox]
  WF -. state, timers .-> DB[(Postgres)]
  DP -. cassettes .-> C[(cassettes/)]
  EV[evals] --> DP
```

See [docs/architecture.md](docs/architecture.md) for the state diagram, how waits and exactly-once effects work, and why the `claims` table mirrors workflow state.

## Design decisions

- **One schema, no codegen.** `packages/domain` holds the Schemas, pure rules, and `HttpApi` contract. The server implements it and the web app derives a typed client at compile time, so renaming a field fails the build everywhere at once.
- **Durable workflow, not a job queue.** The hard part of claims is waiting days across deploys and crashes while timers still fire. `effect/workflow` on Postgres persists progress, and a `kill -9` test proves each claim finishes once.
- **The model never decides on its own.** Models classify and extract; pure code decides. Everything outside clean auto-approval goes to a person.
- **One processing path.** Evals run the same code as the workflow, so what is measured is what runs.
- **Effect UI on the frontend.** Uses the same building blocks as the server (Schemas, Effect, typed client). Experimental (`effect/ui`, pinned to `effect@4.2.1`).

## Testing

```bash
docker compose up -d postgres mailpit
pnpm test                                # unit, property, workflow, kill and model-based tests
pnpm --filter @claim-intake/web e2e      # Playwright against a real server, replaying recordings
```

- **Property tests** (`fast-check`): `decide` never auto-rejects, > €1,500 always needs a second approval, and any failing rule blocks auto-approval; warranty never covers past base + extension; check digits catch every single-digit change; `SourceLocator` finds values at their known boxes.
- **Workflow tests:** real engine with second-scale timers covering triage, reminders, escalation, stale, four-eyes, info requests, concurrent decisions, and restarts while waiting.
- **`kill -9` tests:** kill a real server process against Postgres and SMTP while waiting, between CRM case and email, and right after SMTP send — verifying one CRM case and one email each time.
- **Model-based test:** drives the lifecycle (submit, decide, triage, advance time, restart) against a small state machine.
- **Playwright:** runs main flows against the real server, replaying recorded model outputs.

## What I'd do in production

- Add real photos to the eval set and feed handler corrections back into it.
- Replace the demo user switcher with authentication and roles.
- Add retention policies for stored documents and workflow tables.
- Run several workflow runners instead of one.
- Ingest claims from a mailbox.
- Run the Dataverse and Salesforce adapters against production tenants (so far verified only in a Salesforce developer org and a Dynamics 365 trial with `pnpm crm:verify`; see [docs/crm.md](docs/crm.md)).
- Use an email provider's delivery API instead of Mailpit's search for the crash-safe email check.

## Repo and commands

```
packages/domain     Schemas, HttpApi contract, rules R1–R7, decide, permissions (pure)
packages/server     API, ClaimWorkflow, document processing, OCR, LLM gateway, CRM, mail
packages/web        Effect UI app: claims, upload, review screen, evals, prediction vs truth
packages/evals      eval runner, metrics, OCR box report
packages/generator  the 40 documents and their ground truth
data/               brands, models, parts, registry, documents + ground truth
```

| Command | Purpose |
|---|---|
| `pnpm dev` · `pnpm dev:web` | API on `:8200` · Vite on `:3200` |
| `pnpm seed` · `pnpm db:reset` | Load the registry · drop everything and reseed (server stopped) |
| `pnpm run doctor` | Check key, tools, data, and services; show LLM mode; estimate recording cost |
| `pnpm record` · `pnpm eval:all` | Record real model outputs (about $1) · replay them and write eval reports |
| `pnpm eval:ocr` · `pnpm media` | Key-free OCR box report · re-record screenshots and the GIF |
| `pnpm crm:setup` · `pnpm crm:verify` | Fields and roles in a Salesforce or Dataverse trial org · check the adapter there ([docs/crm.md](docs/crm.md)) |

Two other demos use the same fictional company, Calora Services: [support-triage](https://github.com/kristofsbe/support-triage) (inbound email triage, CRM-linked tickets, and grounded draft replies) and [crm-mcp-gateway](https://github.com/kristofsbe/crm-mcp-gateway) (guarded MCP server for Dynamics 365 and Salesforce cases with human-approved writes).

Ports: app/API 8200, web dev 3200, Postgres 5442, Mailpit 8225 (SMTP 1225). Everything in the data is fictional. MIT licence.
