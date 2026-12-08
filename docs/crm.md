# Live CRMs

By default a decided claim becomes a row in the `crm_cases` table (`CRM_ADAPTER=postgres`). Two adapters write to a real CRM instead; both are idempotent on the claim id, so a workflow replay after a crash never creates a second case.

| | Salesforce (`CRM_ADAPTER=salesforce`) | Dataverse / Dynamics 365 Customer Service (`CRM_ADAPTER=dataverse`) |
|---|---|---|
| Writes | `Case` upserted by external id `Calora_Claim_Id__c`; one `ContentVersion` (the claim document) linked to it | `incident` upserted by alternate key `cal_claimid`; one note (`annotation`) with the document |
| Custom fields | `Calora_Claim_Id__c` (Text 64, External ID, Unique), `Calora_Outcome__c`, `Calora_Amount__c` (Currency), `Calora_Serial__c` | `cal_claimid` (+ key `cal_claimid_key`), `cal_outcome`, `cal_amount` (Decimal), `cal_serialnumber`; publisher `calora` (prefix `cal`), solution `ClaimIntake` |
| Status | `Closed`, with the outcome (approved / rejected) in `Calora_Outcome__c` | active case, outcome in `cal_outcome`, linked to the account "Calora warranty intake (claim-intake)" (an incident needs a customer) |
| Signs in as | the integration user behind the External Client App `ai-demos` (client credentials) | the application user of the Entra app `ai-demos-crm` (client credentials) |
| Access | permission set `Claim Intake API`: Case read/create/edit/delete, the four fields and the standard fields the adapter writes (the integration profile grants none) | security role `Claim Intake API`: case and note create/read/write/append/delete, account read/append-to, read, append-to and write own system jobs (Dataverse checks them when a note is created), note append-to |

Delete is only there for `pnpm crm:verify --cleanup`.

Both adapters passed `pnpm crm:verify` on 2026-12-08: Salesforce in a developer org, Dataverse in a Customer Service trial with the application user holding only its demo roles (least privilege).

## Settings

Read from `~/.config/ai-demos/.env` (never from the repo); one External Client App and one Entra app serve several demos, each with its own permission set or role.

```
SALESFORCE_INSTANCE_URL   SALESFORCE_CLIENT_ID   SALESFORCE_CLIENT_SECRET
DATAVERSE_URL   DATAVERSE_ENV_NAME   DATAVERSE_TENANT_ID   DATAVERSE_CLIENT_ID   DATAVERSE_CLIENT_SECRET
```

`DATAVERSE_ENV_NAME` is a safety check: the adapter and both scripts refuse to write unless the connected organisation's display name equals it.

## Setting up and checking

Each command prints its plan and checks the variables without `--live`; with `--live` every step checks first and only creates what is missing, so it can be run again.

```bash
pnpm crm:setup salesforce --live    # deploy fields + permission set with sf (admin alias `demo`), assign it to the integration user
pnpm crm:setup dataverse --live     # publisher (if missing), solution, columns, alternate key, intake account, role
pnpm crm:verify salesforce --live   # one test case, three createCase calls, exactly one case and one document
pnpm crm:verify dataverse --live
pnpm crm:verify <crm> --live --cleanup   # delete every case whose claim id starts with verify-
```

`crm:verify` creates a case for a claim id `verify-<date>-<random>`, calls `createCase` again (same case, `created: false`, one document), deletes the document as if a crash happened between the upsert and the attachment, and calls it once more (still one case, the document back exactly once).

The Dataverse setup runs as the application user while it still has System Customizer. That is enough for the publisher, solution, columns, key and account, but not for creating the security role (`prvCreateRole`): for that one step the application user needs System Administrator briefly. Afterwards both are removed and `crm:verify` runs on `Claim Intake API` alone.

To run the whole app against a CRM: `CRM_ADAPTER=salesforce node --env-file=.env --env-file=$HOME/.config/ai-demos/.env packages/server/src/main.ts`.
