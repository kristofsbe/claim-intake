/**
 * `pnpm seed`: migrates the database and (re)loads the asset registry from
 * data/registry/*.json. Claims already in the system are left alone unless
 * `--reset-claims` is passed.
 */
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { AppConfig } from "../src/config/AppConfig.ts"
import { DatabaseLive } from "../src/db/Database.ts"
import { loadRegistryFiles } from "../src/registry/ReferenceData.ts"

const resetClaims = process.argv.includes("--reset-claims")

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const { dataDir } = yield* AppConfig
  const r = loadRegistryFiles(dataDir)
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`TRUNCATE registry_claims, registry_contracts, registry_assets, registry_sites, registry_customers, registry_installers`
      for (const c of r.customers) yield* sql`INSERT INTO registry_customers ${sql.insert(c)}`
      for (const s of r.sites) yield* sql`INSERT INTO registry_sites ${sql.insert(s)}`
      for (const i of r.installers) yield* sql`INSERT INTO registry_installers ${sql.insert(i)}`
      for (const a of r.assets) yield* sql`INSERT INTO registry_assets ${sql.insert(a)}`
      for (const k of r.contracts)
        yield* sql`INSERT INTO registry_contracts ${sql.insert({ ...k, service_visits: JSON.stringify(k.service_visits) })}`
      for (const h of r.claims) yield* sql`INSERT INTO registry_claims ${sql.insert(h)}`
      if (resetClaims) yield* sql`TRUNCATE claims, crm_cases, outbound_emails, ai_calls CASCADE`
    })
  )
  yield* Console.log(
    `Seeded ${r.customers.length} customers, ${r.sites.length} sites, ${r.installers.length} installers, ${r.assets.length} assets, ${r.contracts.length} contracts, ${r.claims.length} historical claims${resetClaims ? " (claims reset)" : ""}.`
  )
})

program.pipe(Effect.provide(DatabaseLive.pipe(Layer.provideMerge(AppConfig.layer))), NodeRuntime.runMain)
