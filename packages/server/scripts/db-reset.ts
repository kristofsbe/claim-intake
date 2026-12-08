/**
 * `pnpm db:reset`: drops every table (claims, registry and the workflow
 * engine's cluster_* tables), re-runs the migrations and re-seeds the
 * registry. Stop the server first: the workflow engine caches state and must
 * not see its tables disappear while it runs.
 */

import { execFileSync } from "node:child_process"
import { createConnection } from "node:net"
import { fileURLToPath } from "node:url"
import { PgClient } from "@effect/sql-pg"
import { Console, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { AppConfig } from "../src/config/AppConfig.ts"

const port = Number(process.env.PORT ?? 8200)
const serverRunning = await new Promise<boolean>((resolve) => {
  const s = createConnection({ host: "localhost", port })
  s.on("connect", () => {
    s.end()
    resolve(true)
  })
  s.on("error", () => resolve(false))
})
if (serverRunning && !process.argv.includes("--force")) {
  console.error(`Something is listening on :${port}. Stop the server first (or pass --force).`)
  process.exit(1)
}

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DROP SCHEMA public CASCADE`
  yield* sql`CREATE SCHEMA public`
  yield* Console.log("Dropped all tables.")
})

const PgLive = Layer.unwrap(Effect.map(AppConfig, (c) => PgClient.layer({ url: c.databaseUrl })))

await program.pipe(Effect.provide(PgLive.pipe(Layer.provideMerge(AppConfig.layer))), Effect.scoped, Effect.runPromise)
execFileSync(
  process.execPath,
  [fileURLToPath(new URL("./seed.ts", import.meta.url)), ...process.argv.slice(2).filter((a) => a !== "--force")],
  {
    stdio: "inherit",
    env: process.env
  }
)
