/**
 * BR11 restart safety with a real server process, real Postgres and real
 * SMTP (Mailpit): `kill -9` at three points and check that every claim
 * completes exactly once (one CRM case, one decision email).
 *
 * 1. while the workflow waits for a reviewer;
 * 2. between "create CRM case" and "email the submitter";
 * 3. after the SMTP server accepted the email but before it was recorded.
 *
 * Uses fake LLM outputs (synthetic cassettes) and its own database and port.
 */

import { type ChildProcess, spawn } from "node:child_process"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { PgClient } from "@effect/sql-pg"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { SqlClient } from "effect/sql"
import { repoRoot } from "../../src/config/AppConfig.ts"
import { databaseUrl, ensureFreshDatabase } from "../support/TestDb.ts"

const DB = "claims_kill_test"
const PORT = 8291
const base = `http://localhost:${PORT}`
const storageDir = join(repoRoot, "var", "kill-test-storage")

let server: ChildProcess | undefined
let log = ""

const startServer = async (extraEnv: Record<string, string> = {}) => {
  server = spawn(process.execPath, [join(repoRoot, "packages/server/src/main.ts")], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATABASE_URL: databaseUrl(DB),
      LLM_MODE: "fake",
      DEMO_MODE: "true",
      STORAGE_DIR: storageDir,
      OTEL_TRACES_EXPORTER: "none",
      ...extraEnv
    },
    stdio: ["ignore", "pipe", "pipe"]
  })
  server.stdout?.on("data", (d) => (log += d))
  server.stderr?.on("data", (d) => (log += d))
  await until(async () => (await fetch(`${base}/health`).catch(() => null))?.ok === true, 30_000, "server start")
}

const kill9 = async () => {
  const s = server
  if (!s || s.exitCode !== null) return
  const exited = new Promise((r) => s.once("exit", r))
  s.kill("SIGKILL")
  await exited
}

const until = async (check: () => Promise<boolean>, timeoutMs: number, what: string) => {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs)
      throw new Error(`Timed out waiting for ${what}\n--- server log ---\n${log.slice(-3000)}`)
    await new Promise((r) => setTimeout(r, 200))
  }
}

const query = <A>(f: (sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>) =>
  Effect.runPromise(
    Effect.flatMap(SqlClient.SqlClient, f).pipe(
      Effect.provide(PgClient.layer({ url: Redacted.make(databaseUrl(DB)) })),
      Effect.scoped,
      Effect.orDie
    ) as Effect.Effect<A>
  )

const upload = async (file: string) => {
  const bytes = readFileSync(join(repoRoot, "data", "documents", file))
  const form = new FormData()
  form.append("file", new Blob([bytes], { type: "application/pdf" }), file)
  const res = await fetch(`${base}/v1/claims`, { method: "POST", body: form })
  return ((await res.json()) as { id: string }).id
}

const claim = async (id: string) =>
  (await (await fetch(`${base}/v1/claims/${id}`)).json()) as {
    summary: { state: string; finalOutcome: string | null }
    timeline: Array<{ kind: string; title: string; detail: string }>
  }

const decide = (id: string, actor: string, action: string) =>
  fetch(`${base}/v1/claims/${id}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor, action, reason: null })
  }).then((r) => r.status)

const facts = async (id: string) => {
  const crm = await query((sql) => sql<{ n: number }>`SELECT count(*)::int AS n FROM crm_cases WHERE claim_id = ${id}`)
  const emails = await query(
    (sql) => sql<{ kind: string; attempts: number; sent: boolean; message_id: string }>`
      SELECT kind, attempts, sent_at IS NOT NULL AS sent, message_id FROM outbound_emails
      WHERE claim_id = ${id} AND kind LIKE 'decision:%'`
  )
  const delivered = await Promise.all(
    emails.map(async (e) => {
      const res = await fetch(
        `${process.env.MAILPIT_API_URL ?? "http://localhost:8225"}/api/v1/search?query=${encodeURIComponent(`message-id:"${e.message_id}"`)}`
      )
      return ((await res.json()) as { messages_count: number }).messages_count
    })
  )
  return { crm: crm[0]!.n, emails, delivered }
}

const waitState = (id: string, state: string, timeoutMs = 60_000) =>
  until(async () => (await claim(id)).summary.state === state, timeoutMs, `${id} → ${state}`)

beforeAll(async () => {
  rmSync(storageDir, { recursive: true, force: true })
  await Effect.runPromise(ensureFreshDatabase(DB))
  await startServer()
  // Seed the registry for the rules (same data as `pnpm seed`).
  const seed = spawn(process.execPath, [join(repoRoot, "packages/server/scripts/seed.ts")], {
    env: { ...process.env, DATABASE_URL: databaseUrl(DB) },
    stdio: "ignore"
  })
  await new Promise((r) => seed.once("exit", r))
}, 90_000)

afterAll(async () => {
  await kill9()
})

describe("kill -9 restart safety (real process)", () => {
  it("kill while waiting for review: restart, approve, completes exactly once", async () => {
    const id = await upload("doc-020.pdf")
    await waitState(id, "waiting_review")
    await kill9()
    await startServer()
    expect((await claim(id)).summary.state).toBe("waiting_review")
    expect(await decide(id, "hanne", "approve")).toBe(200)
    await waitState(id, "closed")
    const f = await facts(id)
    expect(f.crm).toBe(1)
    expect(f.emails).toHaveLength(1)
    expect(f.emails[0]).toMatchObject({ kind: "decision:approved", attempts: 1, sent: true })
    expect(f.delivered).toEqual([1])
  }, 120_000)

  it("kill between creating the CRM case and emailing: one case, one email", async () => {
    await kill9()
    await startServer({ TEST_PAUSE_BEFORE_NOTIFY_MS: "6000" })
    const id = await upload("doc-024.pdf")
    await waitState(id, "waiting_review")
    expect(await decide(id, "hanne", "approve")).toBe(200)
    await until(async () => (await facts(id)).crm === 1, 30_000, "CRM case")
    await kill9() // the notify step is sleeping now
    expect((await facts(id)).emails).toHaveLength(0)
    await startServer()
    await waitState(id, "closed")
    const f = await facts(id)
    expect(f.crm).toBe(1)
    expect(f.emails).toEqual([expect.objectContaining({ kind: "decision:approved", attempts: 1, sent: true })])
    expect(f.delivered).toEqual([1])
  }, 120_000)

  it("kill right after SMTP accepted the email: not sent twice", async () => {
    await kill9()
    await startServer({ TEST_KILL_AFTER_SMTP_SEND: "1" })
    const id = await upload("doc-019.pdf")
    await waitState(id, "waiting_review")
    expect(await decide(id, "hanne", "approve")).toBe(200)
    // The server kills itself after the SMTP send.
    await until(async () => server?.exitCode !== null || server?.signalCode !== null, 30_000, "self-kill")
    const before = await facts(id)
    expect(before.emails[0]).toMatchObject({ attempts: 1, sent: false })
    expect(before.delivered).toEqual([1])
    await startServer()
    await waitState(id, "closed")
    const f = await facts(id)
    expect(f.crm).toBe(1)
    expect(f.emails[0]).toMatchObject({ attempts: 1, sent: true })
    expect(f.delivered).toEqual([1])
    const events = (await claim(id)).timeline.filter((e) => e.kind === "email")
    expect(events).toHaveLength(1)
    expect(events[0]!.detail).toContain("delivery confirmed after a restart")
  }, 120_000)
})
