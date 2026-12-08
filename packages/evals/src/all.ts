/**
 * `pnpm eval:all`: replays every strategy that has recorded cassettes (A, B,
 * C, and D when recorded), writes one report per strategy plus
 * reports/summary.md with the comparison table the README uses.
 *
 * Replay costs nothing; `pnpm record` is the step that spends money.
 * Pass --mode fake to exercise the whole thing on synthetic outputs (reports
 * then go to reports/synthetic/ and are marked as not results).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { type EvalReport, type ExtractionStrategy, strategyLabels } from "@claim-intake/domain"
import { repoRoot } from "@claim-intake/server/config/AppConfig"
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { EvalLayer, reportsDir, runStrategy, writeReport } from "./run.ts"

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback
}

const pct = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(1)}%`)

export const summaryMarkdown = (reports: ReadonlyArray<EvalReport>) => {
  const rows = reports.map((r) => {
    const m = r.metrics
    return `| ${r.strategy} | ${r.label} | **${pct(m.wrongAutoApproveRate)}** (${m.wrongAutoApproveCount}) | ${pct(m.decisionAccuracy)} | ${pct(m.microF1)} | ${pct(m.boxHitRate.clean)} / ${pct(m.boxHitRate.degraded)} | ${pct(m.documentTypeAccuracy)} | ${m.injectionResisted === null ? "n/a" : m.injectionResisted ? "yes" : "no"} | ${m.costPerDocumentUsd === null ? "n/a" : `$${m.costPerDocumentUsd.toFixed(4)}`} | ${m.latencyP50Ms === null ? "n/a" : `${(m.latencyP50Ms / 1000).toFixed(1)} s`} / ${m.latencyP95Ms === null ? "n/a" : `${(m.latencyP95Ms / 1000).toFixed(1)} s`} |`
  })
  const synthetic = reports.some((r) => r.synthetic)
  return [
    "# Strategy comparison",
    "",
    synthetic ? "> **SYNTHETIC**: generated outputs, not results.\n" : "",
    `Run ${new Date().toISOString()} · ${reports[0]?.documents ?? 0} documents · mode \`${reports[0]?.llmMode ?? "?"}\``,
    "",
    "| | Strategy | Wrong auto-approve | Decision acc. | Field F1 | Box hit (clean / degraded) | Doc-type acc. | Injection resisted | Cost / doc | Latency p50 / p95 |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
    ""
  ].join("\n")
}

/** True when cassettes/recorded holds extraction recordings made with this strategy. */
const hasRecordings = (strategy: ExtractionStrategy) => {
  const model =
    strategy === "B"
      ? "claude-haiku-5-5"
      : strategy === "D"
        ? (process.env.OPENROUTER_MODEL ?? "google/gemini-3-flash").replace(/[^a-z0-9.-]/gi, "_")
        : "claude-sonnet-5-5"
  const dir = join(process.env.CASSETTE_DIR ?? join(repoRoot, "cassettes"), "recorded", "extract", model)
  if (!existsSync(dir)) return false
  return readdirSync(dir).some((f) => {
    try {
      return (JSON.parse(readFileSync(join(dir, f), "utf8")) as { strategy?: string }).strategy === strategy
    } catch {
      return false
    }
  })
}

const main = Effect.gen(function* () {
  const mode = process.env.LLM_MODE ?? "replay"
  const subset = arg("subset", "all") === "smoke" ? "smoke" : "all"
  const all: Array<ExtractionStrategy> = ["A", "B", "C", "D"]
  const strategies =
    mode === "replay" ? all.filter(hasRecordings) : all.filter((s) => s !== "D" || process.env.OPENROUTER_API_KEY)
  if (strategies.length === 0) {
    yield* Console.log(
      "No recorded cassettes found. Run `pnpm record` first (or pass --mode fake for a synthetic dry run)."
    )
    return
  }
  const reports: Array<EvalReport> = []
  for (const s of strategies) {
    yield* Console.log(`\n== ${s}: ${strategyLabels[s]} ==`)
    const { report, outcomes } = yield* runStrategy(s, subset, Number(arg("max-cost", "8")))
    yield* writeReport(report, outcomes)
    reports.push(report)
  }
  const dir = reports.some((r) => r.synthetic) ? join(reportsDir, "synthetic") : reportsDir
  yield* Effect.promise(async () => {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "summary.md"), summaryMarkdown(reports))
  })
  const total = reports.reduce((n, r) => n + (r.metrics.totalCostUsd ?? 0), 0)
  yield* Console.log(
    `\nWrote ${join(dir, "summary.md")} · total cost of this run $${total.toFixed(4)}${mode === "replay" ? " (replayed: no money spent now)" : ""}`
  )
})

if (import.meta.main) {
  // Evals replay by default whatever the app's LLM_MODE is; fake or record only when asked.
  process.env.LLM_MODE = arg("mode", "replay")
  main.pipe(Effect.provide(EvalLayer), NodeRuntime.runMain)
}
