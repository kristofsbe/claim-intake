/**
 * The morning commands, end to end without a key: `pnpm record` against a
 * local mock of the Messages API writes cassettes; `pnpm eval:all` then
 * replays them with no network and reproduces the same report.
 */

import { spawn } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import type { Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { startMock } from "../scripts/mock-anthropic.ts"

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), "claim-intake-rr-"))
const env = {
  ...process.env,
  ANTHROPIC_API_KEY: "test-key-not-real",
  CLAIM_INTAKE_ANTHROPIC_URL: "http://localhost:8293",
  CASSETTE_DIR: join(tmp, "cassettes"),
  EVAL_REPORTS_DIR: join(tmp, "reports")
}
let mock: Server

beforeAll(() => {
  mock = startMock(8293)
})
afterAll(() => {
  mock?.close()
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

const run = (script: string, args: Array<string>) => runAsync([join(repoRoot, script), ...args], env)

describe("record → replay", () => {
  it("records cassettes through the real provider client and replays them offline", async () => {
    const rec = await run("packages/evals/src/run.ts", ["--mode", "record", "--strategy", "B", "--subset", "smoke"])
    expect(rec.status, rec.stderr + rec.stdout).toBe(0)
    const recorded = JSON.parse(readFileSync(join(tmp, "reports", "strategy-B-smoke.json"), "utf8"))
    expect(recorded.llmMode).toBe("record")
    expect(recorded.synthetic).toBe(false)
    const files = readdirSync(join(tmp, "cassettes", "recorded", "extract", "claude-haiku-5-5"))
    // The mock classifies every page as a claim form, so all 8 smoke documents get extracted.
    expect(files.length).toBe(8)

    await new Promise<void>((r) => mock.close(() => r()))
    const rep = await run("packages/evals/src/all.ts", ["--mode", "replay", "--subset", "smoke"])
    expect(rep.status, rep.stderr + rep.stdout).toBe(0)
    const replayed = JSON.parse(readFileSync(join(tmp, "reports", "strategy-B-smoke.json"), "utf8"))
    expect(replayed.llmMode).toBe("replay")
    expect(replayed.metrics.decisionAccuracy).toBe(recorded.metrics.decisionAccuracy)
    expect(replayed.metrics.microF1).toBe(recorded.metrics.microF1)
    expect(replayed.metrics.totalCostUsd).toBeCloseTo(recorded.metrics.totalCostUsd)
    expect(readFileSync(join(tmp, "reports", "summary.md"), "utf8")).toContain("OCR + Haiku on text")
  }, 600_000)
})
