/**
 * `pnpm doctor` against a fake Models API: validates the key without
 * printing it, copies keys into .env (merging), and fails clearly without one.
 */

import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { mergeEnv, parseEnv } from "../../server/scripts/doctor.ts"

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), "claim-intake-doctor-"))
const KEY = "sk-ant-test-0123456789abcdef"
let server: Server

beforeAll(() => {
  server = createServer((req, res) => {
    const ok = req.headers["x-api-key"] === KEY
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" })
    res.end(JSON.stringify(ok ? { data: [{ id: "claude-sonnet-5-5" }, { id: "claude-haiku-5-5" }] } : { error: {} }))
  }).listen(8294)
})
afterAll(() => {
  server.close()
  rmSync(tmp, { recursive: true, force: true })
})

/** Runs a script without blocking this process (the mock servers live here). */
const runAsync = (args: Array<string>, env: NodeJS.ProcessEnv) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, args, { env })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    child.on("exit", (status) => resolve({ status, stdout, stderr }))
  })

// Never read or write the real repo .env (it may hold real keys).
const doctor = (env: Record<string, string>, args: Array<string>) =>
  runAsync([join(repoRoot, "packages/server/scripts/doctor.ts"), "--dotenv", join(tmp, "repo.env"), ...args], {
    PATH: process.env.PATH ?? "",
    HOME: tmp,
    CLAIM_INTAKE_ANTHROPIC_URL: "http://localhost:8294",
    ...env
  })

describe("doctor", () => {
  it("merges env files without losing other keys", () => {
    expect(mergeEnv("A=1\nANTHROPIC_API_KEY=old\n", { ANTHROPIC_API_KEY: "new", B: "2" })).toBe(
      "A=1\nANTHROPIC_API_KEY=new\nB=2\n"
    )
    expect(parseEnv('export X="y"\n# c\nZ=1')).toEqual({ X: "y", Z: "1" })
  })

  it("validates a good key and never prints it", async () => {
    const source = join(tmp, "good.env")
    writeFileSync(source, `ANTHROPIC_API_KEY=${KEY}\n`)
    const r = await doctor({}, ["--source", source, "--no-copy"])
    expect(r.stdout).toContain("✔ Anthropic key")
    expect(r.stdout).not.toContain(KEY)
  })

  it("reports a rejected key", async () => {
    const source = join(tmp, "bad.env")
    writeFileSync(source, "ANTHROPIC_API_KEY=sk-ant-wrong-key-000000\n")
    const r = await doctor({}, ["--source", source, "--no-copy"])
    expect(r.stdout).toMatch(/✘ Anthropic key\s+rejected \(401\)/)
    expect(r.status).toBe(1)
  })

  it("fails clearly without a key", async () => {
    const r = await doctor({}, ["--source", join(tmp, "missing.env"), "--no-copy"])
    expect(r.stdout).toContain("ANTHROPIC_API_KEY not set")
    expect(r.status).toBe(1)
  })
})
