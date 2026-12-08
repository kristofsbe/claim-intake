import { Layer, Redacted } from "effect"
import { AppConfig } from "../../src/config/AppConfig.ts"
import { DatabaseLive } from "../../src/db/Database.ts"

export const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? "postgres://claims:claims@localhost:5442/claims_test"

/** AppConfig for tests plus a migrated connection to the test database. */
export const TestDb = DatabaseLive.pipe(
  Layer.provideMerge(AppConfig.test({ databaseUrl: Redacted.make(testDatabaseUrl) }))
)
