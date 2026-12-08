/**
 * Postgres client and the schema migrations. The cluster/workflow engine
 * creates its own tables (prefixed `cluster_`) on first use.
 */

import { NodeServices } from "@effect/platform-node"
import { PgClient, PgMigrator } from "@effect/sql-pg"
import { Effect, Layer, Redacted } from "effect"
import { SqlClient } from "effect/sql"
import { AppConfig } from "../config/AppConfig.ts"

const migrations = {
  "0001_claims": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      CREATE TABLE claims (
        id text PRIMARY KEY,
        sha256 text NOT NULL UNIQUE,
        file_name text NOT NULL,
        media_type text NOT NULL,
        storage_path text NOT NULL,
        received_at timestamptz NOT NULL DEFAULT now(),
        state text NOT NULL,
        reminded boolean NOT NULL DEFAULT false,
        escalated boolean NOT NULL DEFAULT false,
        stale boolean NOT NULL DEFAULT false,
        assignee text,
        waiting_since timestamptz,
        next_deadline timestamptz,
        next_deadline_kind text,
        review_round int NOT NULL DEFAULT 0,
        pages jsonb NOT NULL DEFAULT '[]',
        ocr jsonb,
        classification jsonb,
        extraction jsonb,
        rules jsonb NOT NULL DEFAULT '[]',
        decision jsonb,
        first_approval_by text,
        final_outcome text,
        close_reason text,
        crm_case_id text,
        trace_id text,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`
    yield* sql`CREATE INDEX claims_received_at ON claims (received_at DESC)`
    yield* sql`
      CREATE TABLE claim_events (
        id bigserial PRIMARY KEY,
        claim_id text NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
        at timestamptz NOT NULL DEFAULT now(),
        kind text NOT NULL,
        title text NOT NULL,
        detail text NOT NULL DEFAULT '',
        actor text,
        ai jsonb,
        dedupe_key text UNIQUE
      )`
    yield* sql`CREATE INDEX claim_events_claim ON claim_events (claim_id, id)`
    yield* sql`
      CREATE TABLE corrections (
        id bigserial PRIMARY KEY,
        claim_id text NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
        at timestamptz NOT NULL DEFAULT now(),
        actor text NOT NULL,
        path text NOT NULL,
        before jsonb,
        after jsonb
      )`
    yield* sql`
      CREATE TABLE ai_calls (
        id bigserial PRIMARY KEY,
        claim_id text,
        step text NOT NULL,
        model text NOT NULL,
        prompt_version text NOT NULL,
        input_tokens int NOT NULL,
        output_tokens int NOT NULL,
        cost_usd numeric(12, 6) NOT NULL,
        latency_ms int NOT NULL,
        mode text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`
    // One CRM case per claim, whatever happens: the claim id is the key.
    yield* sql`
      CREATE TABLE crm_cases (
        claim_id text PRIMARY KEY,
        case_id text NOT NULL,
        adapter text NOT NULL,
        payload jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`
    // Outbox: one email per (claim, kind). `sent_at` null means "send in flight".
    yield* sql`
      CREATE TABLE outbound_emails (
        claim_id text NOT NULL,
        kind text NOT NULL,
        message_id text NOT NULL UNIQUE,
        to_address text NOT NULL,
        subject text NOT NULL,
        body text NOT NULL,
        language text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        sent_at timestamptz,
        attempts int NOT NULL DEFAULT 0,
        PRIMARY KEY (claim_id, kind)
      )`
  }),
  "0002_registry": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE registry_customers (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL, phone text NOT NULL, language text NOT NULL)`
    yield* sql`CREATE TABLE registry_sites (id text PRIMARY KEY, customer_id text NOT NULL REFERENCES registry_customers(id), street text NOT NULL, postal_code text NOT NULL, city text NOT NULL)`
    yield* sql`CREATE TABLE registry_installers (id text PRIMARY KEY, company text NOT NULL, contact_name text NOT NULL, vat text NOT NULL, email text NOT NULL, phone text NOT NULL, language text NOT NULL)`
    yield* sql`CREATE TABLE registry_assets (id text PRIMARY KEY, serial text NOT NULL UNIQUE, brand text NOT NULL, model text NOT NULL, site_id text NOT NULL REFERENCES registry_sites(id), install_date date NOT NULL, installer_id text)`
    yield* sql`CREATE TABLE registry_contracts (id text PRIMARY KEY, asset_id text NOT NULL REFERENCES registry_assets(id), start_date date NOT NULL, end_date date, service_visits jsonb NOT NULL)`
    yield* sql`CREATE TABLE registry_claims (id text PRIMARY KEY, serial text NOT NULL, failure_date date NOT NULL, received_date date NOT NULL, outcome text NOT NULL)`
  })
}

const migration0003 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  // Human review decisions, one per (claim, wait). Also the audit trail of who decided what.
  yield* sql`
    CREATE TABLE review_decisions (
      id bigserial PRIMARY KEY,
      claim_id text NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
      wait text NOT NULL,
      action text NOT NULL,
      actor text NOT NULL,
      reason text,
      at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (claim_id, wait)
    )`
  yield* sql`ALTER TABLE claims ADD COLUMN span_id text`
  yield* sql`ALTER TABLE claims ADD COLUMN pending_wait text`
})

export const PgLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* AppConfig
    return PgClient.layer({ url: config.databaseUrl })
  })
)

export const MigrationsLive = PgMigrator.layer({
  loader: PgMigrator.fromRecord({ ...migrations, "0003_review_decisions": migration0003 })
}).pipe(Layer.provide(NodeServices.layer))

/** A migrated database connection. */
export const DatabaseLive = MigrationsLive.pipe(Layer.provideMerge(PgLive))

export const pgUrl = (url: string) => Redacted.make(url)
