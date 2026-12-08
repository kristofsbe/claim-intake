# claim-intake

**Warranty claims arrive as PDFs, scans and phone photos. This reads them, points at where on the page every value came from, checks them against the asset registry and the warranty rules, and approves only the clean small ones. Everything else waits for a person on a durable workflow that survives restarts, reminds, escalates and enforces four-eyes.**

![Demo: claims arrive, the review screen highlights the source of each field, a reminder and an escalation fire, a manager gives the second approval](media/demo.gif)

**First recorded run, 40 documents** (34 claims, 6 non-claims; [docs/evals.md](docs/evals.md)):

| Strategy | Wrong auto-approve | Decision acc. | Field F1 | Box hit clean / photos and scans | Cost / doc |
|---|---|---|---|---|---|
| A · Sonnet vision on the pages | **0 of 28** | 92.5% | 99.7% | 99.8% / 96.5% | $0.016 |
| B · OCR + Haiku (default) | **0 of 28** | 82.5% | 97.7% | 99.8% / 97.5% | $0.001 |
| C · OCR + Sonnet | **0 of 28** | 85.0% | 97.9% | 99.8% / 97.5% | $0.009 |

Every wrong decision is a clean claim sent to a person instead of approved (phone photos, an O/0 serial the model flags, the wrong person taken as submitter); none goes the other way. Recording all three on the whole set cost $0.98.

**Source boxes found without a model: 99.8% on clean documents, 96.6% on photos and scans** (OCR + SourceLocator against the generator's ground-truth boxes, IoU ≥ 0.5, 680 boxes; the photo number was tuned on the same 9 photos, so expect lower on new ones).

```bash
docker compose up -d --build   # Postgres, Mailpit and the app (API + web UI + OCR tools)
pnpm install && pnpm seed      # load the asset registry
open http://localhost:8200     # press "Play demo"
```

No API key needed: the app replays the recorded model outputs in `cassettes/recorded/` for the 40 dataset documents (the header says `replay`). To process your own documents, set `ANTHROPIC_API_KEY` and `LLM_MODE=live`. Mail lands in Mailpit at <http://localhost:8225>. The user switcher acts as Hanne (claims handler) or Mathieu / Sofie (warranty managers).

## What it does

_Calora Services_ (fictional) installs and maintains heat pumps, boilers and ventilation in Belgium. Installers and customers send warranty claims on three claim forms or as a letter, in Dutch, French or English. Today a handler retypes the fields and checks by hand whether the serial is real, registered at that address, still under warranty (which depends on annual services under a contract) and not a duplicate.

| | |
|---|---|
| **Classify** | claim form, claim letter, invoice, appliance photo or other. If the model thinks it isn't a claim, a person confirms that (triage); nothing is closed on the model's word |
| **Extract** | 18 fields plus part lines, each with **the page and box where it was found** and a confidence |
| **Validate** | seven pure rules: serial check digit (R1), dates (R2), registered at this site (R3), in warranty, with the extension only when no annual service was skipped (R4), duplicates (R5), parts and amounts (R6), installer VAT number (R7) |
| **Decide** | `auto_approve` only if every rule passes, every required field is confident and the total is ≤ €500. Never auto-reject: out of warranty becomes `suggest_reject` for a person |
| **Wait** | a durable workflow waits for the person: reminder after 24 h, escalation to the warranty manager after 72 h, `stale` after 5 days (never decided by a timer). Above €1,500 an approval needs a second, different manager |
| **Finish** | exactly one CRM case and one email to the submitter in their language, even across crashes |
| **Audit** | every step, AI call (model, prompt version, tokens, cost), rule result, correction and decision on the claim's timeline |

![Review screen: the page with a highlighted box per field, the fields with confidence and rule badges, rules R1–R7, the decision and the timeline](media/review.png)

## Start here

Four files carry the design; read them in this order:

1. [`packages/domain/src/rules/Decide.ts`](packages/domain/src/rules/Decide.ts): the decision policy, a pure function.
2. [`packages/domain/src/rules/Rules.ts`](packages/domain/src/rules/Rules.ts): R1–R7, pure functions over the claim and the registry.
3. [`packages/server/src/workflow/ClaimWorkflow.ts`](packages/server/src/workflow/ClaimWorkflow.ts): the claim lifecycle as one durable workflow.
4. [`packages/server/src/claims/DocumentProcessing.ts`](packages/server/src/claims/DocumentProcessing.ts) (and the [`Pipeline.ts`](packages/server/src/claims/Pipeline.ts) around it): document → decision, shared by the workflow and the evals.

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

More in [docs/architecture.md](docs/architecture.md): the state diagram, how the waits and exactly-once effects work, and why the claims table mirrors workflow state.

## Decisions worth knowing

- **One schema, no codegen.** `packages/domain` holds the Schemas, the pure rules and the `HttpApi` definition. The server implements it and the web app calls it through a client derived from it at compile time, so a renamed field fails to compile everywhere at once.
- **Durable workflow, not a job queue.** The interesting part of claims is the wait: days, across deploys and crashes, with timers that must fire even if the server was down. `effect/workflow` on Postgres keeps each claim's progress; a `kill -9` test proves a claim finishes exactly once.
- **The model never decides on its own.** It classifies and extracts; pure code decides, and every path that isn't a clean auto-approval ends with a person.
- **One processing path.** The evals run the same code as the workflow, so what is measured is what runs.
- **Effect UI** for the web app, deliberately: the UI is built the same way as the server (Schemas, Effect, typed client). It is experimental (`effect/ui`, pinned to `effect@4.2.1`).

## Testing

```bash
docker compose up -d postgres mailpit
pnpm test                                # unit, property, workflow, kill and model-based tests
pnpm --filter @claim-intake/web e2e      # Playwright against a real server, replaying recordings
```

- **Property tests** (fast-check): `decide` never auto-rejects, > €1,500 always needs a second approval, any failing rule blocks auto-approval; warranty never covers past base + extension; check digits catch every single-digit change; SourceLocator finds a value at its known box.
- **Workflow tests** on the real engine with second-scale timers: triage, reminder, escalation, stale, four-eyes, request info, concurrent decisions, restart while waiting.
- **`kill -9` tests** against a real server process, Postgres and SMTP: one CRM case and one email after a crash while waiting, between the CRM case and the email, and right after the SMTP send.
- **Model-based test** of the lifecycle (submit, decide, triage, let time pass, restart) against a small state machine.
- **Playwright** runs the main flows against the real server, replaying the recorded model outputs.

## What I'd do in production

Real photos in the eval set; corrections fed back into it; authentication and roles instead of the demo user switcher; retention for documents and workflow tables; several workflow runners; ingestion from a mailbox; the Dataverse and Salesforce adapters run against production tenants (today: verified in a Salesforce developer org and a Dynamics 365 trial with `pnpm crm:verify`, see [docs/crm.md](docs/crm.md)); an email provider's own delivery API instead of Mailpit's search for the crash-safe email check.

## Repo and commands

```
packages/domain     Schemas, HttpApi contract, rules R1–R7, decide, permissions (pure)
packages/server     API, ClaimWorkflow, document processing, OCR, LLM gateway, CRM, mail
packages/web        Effect UI app: claims, upload, review screen, evals, prediction vs truth
packages/evals      eval runner, metrics, OCR box report
packages/generator  the 40 documents and their ground truth
data/               brands, models, parts, registry, documents + ground truth
```

| Command | |
|---|---|
| `pnpm dev` · `pnpm dev:web` | API on :8200 · Vite on :3200 |
| `pnpm seed` · `pnpm db:reset` | load the registry · drop everything and reseed (server stopped) |
| `pnpm run doctor` | check key, tools, data, services; show the LLM mode; estimate the recording cost |
| `pnpm record` · `pnpm eval:all` | record real model outputs (about $1) · replay them and write the eval reports |
| `pnpm eval:ocr` · `pnpm media` | key-free OCR box report · re-record screenshots and the GIF |
| `pnpm crm:setup` · `pnpm crm:verify` | fields and roles in a Salesforce or Dataverse trial org · check the adapter there ([docs/crm.md](docs/crm.md)) |

Ports: app/API 8200, web dev 3200, Postgres 5442, Mailpit 8225 (SMTP 1225). Everything in the data is fictional. MIT licence.
