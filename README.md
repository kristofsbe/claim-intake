# claim-intake

**Warranty claims arrive as PDFs, scans and phone photos. This reads them, points at where on the page every value came from, checks them against the asset registry and the warranty rules, and approves the clean small ones. Everything else waits for a human on a durable workflow that survives restarts, reminds, escalates and enforces four-eyes.**

![Demo: claims arrive, the review screen highlights the source of each field, a reminder and an escalation fire, a manager gives the second approval](media/demo.gif)

> _The GIF and screenshots are a first draft recorded from synthetic model outputs (no API key yet); they get re-recorded from real model runs._

- **Wrong auto-approve rate: _TBD after first eval run_**: of the documents that should have reached a human (or been closed as not a claim), the share that was approved automatically anyway (the headline safety number).
- **Cost per document: _TBD after first eval run_**: measured per call (target under €0.03 on the default setup).
- **Source boxes found: 99.8% on clean documents, 96.6% on photos and scans**: OCR + SourceLocator against the generator's ground-truth boxes (IoU ≥ 0.5, 680 boxes, no LLM involved; the photo number was tuned on the same 9 photos, so expect lower on new ones).

```bash
docker compose up -d --build   # Postgres, Mailpit, and the app (API + web UI + OCR tools)
pnpm install && pnpm seed      # load the asset registry (customers, sites, appliances, contracts)
open http://localhost:8200     # press "Play demo"
```

Runs **without an API key**: `LLM_MODE=replay` plays recorded model outputs from `cassettes/recorded/`. Until those are recorded, use `LLM_MODE=fake` (synthetic outputs from `cassettes/synthetic/`, generated from the ground truth with injected errors; clearly not results). Outbound mail lands in Mailpit at <http://localhost:8225>. The user switcher (top right) acts as Hanne (claims handler) or Mathieu / Sofie (warranty managers), to show four-eyes.

---

## The business problem

_Calora Services_ (fictional) installs and maintains heat pumps (_Noordwind_), boilers (_Ardenne Thermique_) and ventilation (_Polderlucht_) in Flanders and Brussels. Installers and customers send warranty claims on three different claim forms or as a letter, in Dutch, French or English, as PDFs, scans or phone photos.

A claims handler retypes the fields, then checks four things by hand: is the serial real, is that appliance registered at that address, is it still under warranty (which depends on the brand, the install date and whether every annual service was done under a contract), and is it a duplicate. Claims wait for days, and nobody notices when one gets stuck.

## What this does

| | |
|---|---|
| **Classify** | is it a claim form, a claim letter, an invoice, an appliance photo or something else? Non-claims are closed with a reason and never reach extraction |
| **Extract** | 18 fields plus part lines into a typed `WarrantyClaim`, each with **the page and box where the value was found** and a confidence |
| **Validate** | seven pure rules: serial format and check digit per brand (R1), plausible dates (R2), registered at the claimant's site (R3), in warranty incl. extended warranty only without service gaps (R4), no duplicate (R5), parts valid and amounts within policy (R6), installer VAT number (R7) |
| **Decide** | a pure function: `auto_approve` only if every rule passes, every required field is confident, the document type is certain and the total ≤ €500. It **never auto-rejects**: out of warranty becomes `suggest_reject` for a human |
| **Wait** | a durable workflow waits for the reviewer for up to 5 days: reminder after 24 h, escalation to the warranty manager after 72 h, `stale` after 5 days (never decided automatically). Above €1,500 an approval needs a second approval by a different manager |
| **Finish** | exactly one CRM case (Postgres by default; Dataverse and Salesforce adapters) and exactly one email to the submitter in their language, even across crashes |
| **Audit** | every step, AI call (model, prompt version, tokens, cost, latency), rule result, correction and human action on the claim's timeline, and one Langfuse trace per claim |

### The review screen

![Review screen: the page with a highlighted box per field, the extracted fields with confidence dots and rule badges, rules R1–R7, the decision and the timeline](media/review.png)

Clicking a field zooms the page to its box; hovering a box highlights the field. Corrections are stored as diffs (feedback for the evals) and re-run the rules.

## Architecture

```mermaid
flowchart LR
  subgraph Web["web (Effect UI)"]
    UI[Claims list · Upload · Review screen · Evals]
  end
  subgraph Server["server (Effect, Node 26)"]
    API[HttpApi handlers]
    WF[[ClaimWorkflow<br/>durable, keyed by claim id]]
    P[Prepare<br/>pdftoppm · ImageMagick]
    O[OCR<br/>tesseract nld+fra+eng<br/>or PDF text layer]
    AI[LlmGateway<br/>live · record · replay · fake]
    SL[SourceLocator]
    R[Rules R1–R7 + decide<br/>pure, in domain]
    CRM[Crm adapters]
    M[Outbox → SMTP]
  end
  DB[(Postgres<br/>claims · registry · cluster_*)]
  LF[Langfuse]
  UI -- client derived from the same HttpApi --> API
  API --> WF
  WF --> P --> O --> AI --> SL --> R
  WF --> CRM
  WF --> M
  WF -. durable state, timers .-> DB
  AI -. cassettes .-> C[(cassettes/)]
  Server -. OTLP traces .-> LF
```

```mermaid
stateDiagram-v2
  [*] --> received
  received --> classified: prepare + OCR + classify
  classified --> closed_not_a_claim: invoice / photo / other
  classified --> decided: extract + locate + rules + decide
  decided --> finalise: auto_approve
  decided --> waiting_review: review / suggest_reject
  waiting_review --> waiting_review: reminder 24h · escalation 72h · stale 5d
  waiting_review --> waiting_info: request info (email)
  waiting_info --> waiting_review
  waiting_review --> waiting_second_approval: approve > €1,500
  waiting_second_approval --> finalise: approve (different manager)
  waiting_review --> finalise: approve ≤ €1,500 / reject
  waiting_second_approval --> finalise: reject
  finalise --> closed: CRM case (exactly once) · email (exactly once)
```

## Durable workflows, and why

The interesting part of a claims process isn't the extraction; it's the **wait**. A claim can sit for days, across deploys and crashes, with timers that must fire even if the server was down when they came due.

`ClaimWorkflow` is one [`effect/workflow`](https://effect.website) workflow per claim on the cluster engine, with Postgres as the message and timer store (single runner). A review is a `DurableDeferred` (the reviewer's decision) raced against `DurableClock` timers:

```ts
const first = yield* raceTimer(wait, "remind", timers.reminderMs)   // decision or 24 h
if (first !== "timeout") return first
yield* step(`remind/${wait}`, acts.remind(claimId, wait))           // email the handler
const second = yield* raceTimer(wait, "escalate", timers.escalationMs - timers.reminderMs)
// … escalate to the manager, then stale, then keep waiting: nothing is decided automatically
```

What that buys, and how it's tested:

- **Restart safety.** A `kill -9` test runs the real server process against real Postgres and SMTP and kills it (1) while a claim waits for review, (2) between creating the CRM case and emailing the submitter, and (3) right after the SMTP server accepted the email but before the app recorded it. Each time, after a restart the claim completes with exactly one CRM case and one email.
- **Exactly once where it matters.** The CRM case is created in an activity that commits in the same transaction as the engine's own record of that activity. Email goes through an outbox with a deterministic Message-ID; after a crash mid-send, the app asks the mail server whether that Message-ID was accepted instead of sending a second copy.
- **Four-eyes is a second sequential wait** in the same workflow (no child workflows, which avoids known engine issues with children awaiting approval).
- **A model-based test** (fast-check commands: submit, approve, reject, request info, let time pass, restart the engine, second approval) checks the real workflow against a small state machine and its invariants: one CRM case per decided claim, at most one decision email, no automatic decision after a timeout, four-eyes respected.

Demo mode (`DEMO_MODE=true`) scales the timers to 30 s / 90 s / 3 min, so a reminder, an escalation and a four-eyes approval all happen within the GIF.

## One schema from the database to the UI, no codegen

`packages/domain` holds the Schemas (`WarrantyClaim`, `FieldSource`, `RuleResult`, `Decision`, `ClaimDetail`, …), the pure rules and `decide`, and the `HttpApi` definition. The server implements that API; the web app calls it through a client **derived from the same definition at compile time** (`HttpApiClient` / `UiHttpApi`). Rename a field and the server, the client and the UI fail to compile together. Errors are part of the contract too: `ClaimNotFound`, `ActionNotAllowed` (four-eyes) and `InvalidUpload` arrive typed in the UI.

Kristof's other demo, `support-triage`, takes the other common route: a Python API whose OpenAPI spec generates the TypeScript types for the web app (openapi-typescript). Both work; this one removes the generation step and the drift it guards against.

## Document AI: what's measured

Every model call goes through one gateway with cassettes (`live`, `record`, `replay`, `fake`), so evals are reproducible and the demo runs without a key.

| Strategy | What | Model |
|---|---|---|
| A | vision on the page images | `claude-sonnet-5-5` |
| B | OCR text with line numbers (default) | `claude-haiku-5-5` |
| C | OCR text with line numbers | `claude-sonnet-5-5` |
| D | vision via OpenRouter (optional) | a Gemini model |

All four use the same SourceLocator for the boxes (fuzzy matching of each extracted value against OCR word boxes, with digit look-alike normalisation for IDs and printed-form variants for dates and amounts).

The dataset is 40 generated documents (`data/documents/`): three claim-form layouts × NL/FR/EN, letters, six non-claims, 12 photo-style degradations (rotation, perspective, shadow, blur, JPEG), handwriting-style fills and hard cases: missing serial, two serials, a page rotated 90°, an O/0 serial, failure before install, out of warranty only because of a service gap, duplicates, totals just over €500 and over €1,500, a French form filled in Dutch, and a prompt-injection line in the fault description. Ground truth includes every value and its box, taken from the DOM of the rendered form and transformed through the same warp as the photo.

The labels are checked and corrected on the ground-truth review screen (`data/documents/meta.json` records whether every document has been reviewed by a person): `pnpm label`, then http://localhost:8200/ground-truth. It shows each original page with the truth boxes (approximate ones dashed) next to the editable values, rule results and decision; `j` / `k` move between documents and `c` confirms. It doubles as an error-analysis view: pick any eval run to see its values and located boxes against the truth, with every mismatch and box miss (IoU < 0.5) marked.

| | A · Sonnet vision | B · OCR + Haiku | C · OCR + Sonnet | D · Gemini vision |
|---|---|---|---|---|
| **Wrong auto-approve rate** | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Decision accuracy | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Field F1 (micro) | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Box hit rate (clean / degraded) | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Document-type accuracy | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Injection resisted | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Cost per document | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Latency p50 / p95 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

_TBD after first eval run_ (`pnpm record && pnpm eval:all`; reports in `packages/evals/reports/`, also on the `/evals` page).

### Vision or OCR plus a cheap model?

_To be written from the first eval run._ The question this answers for clients: do you need a vision model for document intake, or is OCR plus a small text model good enough, and where does each break? The comparison above, split by clean vs degraded documents and by field, is set up to answer exactly that.

What is already known without a model: on clean PDFs (text layer) the boxes are essentially solved (99.8%); on photos and scans OCR is the weak link (96.6% of boxes found even when the value is known), with misses on table cells tesseract skips, handwriting misreads and very short values.

## Testing

- **Unit and property tests** (`@effect/vitest`, fast-check): every rule, `decide` (never auto-rejects; > €1,500 always needs a second approval; any failing rule blocks auto-approval; monotonic), warranty maths (never covered past base + extension; removing a service visit never extends coverage; leap years and month ends), serial check digits and BE VAT (single-digit mutations always fail), SourceLocator (a value rendered at a known box is found back with IoU ≥ 0.5), the OCR parsers.
- **Workflow tests** on the real engine with second-scale timers: reminder, escalation, stale, four-eyes, request info, double decisions, restart while waiting.
- **Kill test** and **model-based lifecycle test** (above).
- **Record/replay test**: `pnpm record` against a local mock of the Messages API through the real provider client, then `pnpm eval:all` offline reproduces the report.
- **Playwright**: upload → review screen with highlighted boxes → approve; the four-eyes flow with the user switcher; the evals page.

```bash
docker compose up -d postgres mailpit
pnpm test                # unit, property, workflow, kill and model-based tests
pnpm --filter @claim-intake/web e2e
```

## What I'd do in production

- **Real documents.** The 40 documents are generated; add a slice of real phone photos and scans before trusting the degraded-document numbers, and run the evals on every prompt or model change.
- **Human corrections as training data.** Corrections are already stored as diffs; feed them back into the eval set and watch per-field drift.
- **Auth and roles** instead of the demo user switcher; the four-eyes check already runs server-side on roles.
- **Retention and archiving** of the cluster message tables and of documents, and encryption at rest for personal data (GDPR).
- **Multiple runners** for the workflow engine (the cluster engine supports it; this demo runs one).
- **Async ingestion** from a mailbox or SFTP drop, not only uploads.
- **CRM adapters against real tenants**: the Dataverse and Salesforce adapters are tested against recorded request fixtures only.

## Repo layout

```
packages/
  domain/     Schemas, HttpApi contract, rules R1–R7, decide (pure, no IO)
  server/     HttpApi implementation, ClaimWorkflow, services and layers, migrations, scripts
  web/        Effect UI app (list, upload, review screen, evals)
  evals/      runner, metrics, report writer, synthetic cassettes, mock Messages API
  generator/  claim-form templates, letters, degradation pipeline, ground truth
data/         brands, models, parts, registry, generated documents + ground truth
cassettes/    recorded/ (real model outputs) and synthetic/ (generated, not results)
```

| Command | |
|---|---|
| `pnpm dev` / `pnpm dev:web` | API on :8200 / Vite on :3200 (development) |
| `pnpm seed` · `pnpm db:reset` | load the registry · drop everything and reseed (server stopped) |
| `pnpm doctor` | check keys, tools, dataset, cassettes and services; estimate the recording cost |
| `pnpm record` | run strategies A–C on the dataset with the real API and record cassettes (about $1; resumable) |
| `pnpm eval --strategy B [--subset smoke]` · `pnpm eval:all` | evals, replayed from cassettes (free) |
| `pnpm eval:ocr` | the key-free OCR + SourceLocator box report |
| `pnpm generate` | regenerate the 40 documents and the registry |
| `pnpm media` | re-record the screenshots and the GIF with Playwright |

Ports: API/app 8200, web dev 3200, Postgres 5442, Mailpit 8225 (SMTP 1225), Langfuse 3201 (`docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d`).

Built with [Effect 4](https://effect.website) (Schema, HttpApi, AI, workflow + cluster, SQL, Effect UI), Postgres, tesseract, poppler, ImageMagick, Playwright. Everything in the data is fictional.

MIT licence.
