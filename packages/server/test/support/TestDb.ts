import { PgClient } from "@effect/sql-pg"
import { Effect, Layer, Redacted } from "effect"
import { SqlClient } from "effect/sql"
import { AppConfig } from "../../src/config/AppConfig.ts"
import { DatabaseLive } from "../../src/db/Database.ts"

const base = process.env.TEST_DATABASE_URL ?? "postgres://claims:claims@localhost:5442/claims_test"

export const testDatabaseUrl = base

/** The URL of another database on the same server as the test database. */
export const databaseUrl = (name: string) => base.replace(/\/[^/]+$/, `/${name}`)

/**
 * Each suite that runs a workflow engine gets its own database: two runners
 * sharing cluster tables would compete for the same shards.
 */
export const ensureFreshDatabase = (name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    yield* sql.unsafe(`CREATE DATABASE ${name}`)
  }).pipe(Effect.provide(PgClient.layer({ url: Redacted.make(base) })), Effect.scoped, Effect.orDie)

/** AppConfig for tests plus a migrated connection to the test database. */
export const TestDb = DatabaseLive.pipe(Layer.provideMerge(AppConfig.test({ databaseUrl: Redacted.make(base) })))
