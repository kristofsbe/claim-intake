/**
 * The real stack for the Playwright suite and `pnpm media`: builds the web
 * app, creates a fresh database, seeds the registry and starts the server,
 * which serves the built app itself. Needs Postgres and Mailpit (docker
 * compose).
 *
 * As the suite's `globalSetup` it runs in fake LLM mode: no keys, no model
 * calls; the server answers each dataset document (known by its SHA-256)
 * with synthetic outputs derived from its ground truth.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { mkdirSync, openSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { databaseUrl, ensureFreshDatabase } from "../../server/test/support/TestDb.ts"

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))

export interface ServerOptions {
  readonly port: number
  readonly database: string
  readonly storageDir: string
  readonly llmMode: string
}

export const sh = (cmd: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = process.env) => {
  const r = spawnSync(cmd, args, { cwd: repoRoot, env, stdio: "inherit" })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed`)
}

const waitForHealth = async (url: string, child: ChildProcess, log: string) => {
  const started = Date.now()
  while (Date.now() - started < 60_000) {
    if (child.exitCode !== null) {
      throw new Error(`The server exited with code ${child.exitCode}:\n${readFileSync(log, "utf8").slice(-2000)}`)
    }
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false
      )
    )
      return
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`The server didn't answer ${url} within 60 s`)
}

/** Starts the stack; resolves to a function that stops the server. */
export const startServer = async (o: ServerOptions): Promise<() => Promise<void>> => {
  const base = `http://localhost:${o.port}`
  console.log("Building the web app…")
  sh("pnpm", ["--filter", "@claim-intake/web", "build"])

  console.log(`Fresh database ${o.database}…`)
  await Effect.runPromise(ensureFreshDatabase(o.database))
  rmSync(o.storageDir, { recursive: true, force: true })
  mkdirSync(o.storageDir, { recursive: true })

  const env = { ...process.env, DATABASE_URL: databaseUrl(o.database) }
  const log = join(repoRoot, "var", `${o.database}.log`)
  console.log(`Server log: ${log}`)
  const server = spawn(process.execPath, [join(repoRoot, "packages/server/src/main.ts")], {
    cwd: repoRoot,
    env: {
      ...env,
      PORT: String(o.port),
      LLM_MODE: o.llmMode,
      DEMO_MODE: "true",
      STATIC_DIR: join(repoRoot, "packages/web/dist"),
      STORAGE_DIR: o.storageDir,
      PUBLIC_URL: base,
      OTEL_TRACES_EXPORTER: "none"
    },
    stdio: ["ignore", openSync(log, "w"), "inherit"]
  })
  const stop = async () => {
    if (server.exitCode !== null) return
    const exited = new Promise((r) => server.once("exit", r))
    server.kill("SIGTERM")
    await exited
  }
  try {
    await waitForHealth(`${base}/health`, server, log)
    sh(process.execPath, [join(repoRoot, "packages/server/scripts/seed.ts")], env)
  } catch (e) {
    await stop()
    throw e
  }
  console.log(`Server on ${base} (LLM_MODE=${o.llmMode})`)
  return stop
}

export const E2E_PORT = 8297

/** Playwright `globalSetup`: the returned function is the teardown. */
export default () =>
  startServer({
    port: E2E_PORT,
    database: "claims_e2e",
    storageDir: join(repoRoot, "var", "e2e-storage"),
    llmMode: "fake"
  })
