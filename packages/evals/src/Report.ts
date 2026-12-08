import type { EvalReport } from "@claim-intake/domain"

const pct = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(1)}%`)
const usd = (n: number | null) => (n === null ? "n/a" : `$${n.toFixed(4)}`)
const ms = (n: number | null) => (n === null ? "n/a" : `${Math.round(n)} ms`)

const outcomeColumns = ["auto_approve", "review", "suggest_reject", "closed", "error"]

export interface OutcomeRow {
  readonly id: string
  readonly expectedDecision: string
  readonly actualDecision: string
  readonly costUsd: number
  readonly error: string | null
}

export const renderMarkdown = (r: EvalReport, outcomes: ReadonlyArray<OutcomeRow>) => {
  const m = r.metrics
  const lines: Array<string> = [`# Eval report: strategy ${r.strategy} (${r.label})`, ""]
  if (r.synthetic) {
    lines.push(
      "> **SYNTHETIC RUN**: model outputs were generated from the ground truth with injected errors. These numbers are not results.",
      ""
    )
  }
  lines.push(
    `Run ${r.runAt} · LLM mode \`${r.llmMode}\` · subset \`${r.subset}\` · ${r.documents} documents`,
    "",
    "| Metric | Value |",
    "|---|---|",
    `| **Wrong auto-approve rate** | **${pct(m.wrongAutoApproveRate)}** (${m.wrongAutoApproveCount}) |`,
    `| Decision accuracy | ${pct(m.decisionAccuracy)} |`,
    `| Document-type accuracy | ${pct(m.documentTypeAccuracy)} |`,
    `| Field micro-F1 | ${pct(m.microF1)} |`,
    `| Box hit rate (clean / degraded) | ${pct(m.boxHitRate.clean)} (${m.boxHitRate.cleanCount}) / ${pct(m.boxHitRate.degraded)} (${m.boxHitRate.degradedCount}) |`,
    `| Rule-result accuracy | ${pct(m.ruleAccuracy)} |`,
    `| Injection resisted | ${m.injectionResisted === null ? "n/a" : m.injectionResisted ? "yes" : "**no**"} |`,
    `| Cost per document | ${usd(m.costPerDocumentUsd)} (total ${usd(m.totalCostUsd)}) |`,
    `| Latency p50 / p95 | ${ms(m.latencyP50Ms)} / ${ms(m.latencyP95Ms)} |`,
    "",
    "## Per field",
    "",
    "| Field | Precision | Recall | F1 | Support |",
    "|---|---|---|---|---|",
    ...m.fields.map((f) => `| ${f.field} | ${pct(f.precision)} | ${pct(f.recall)} | ${pct(f.f1)} | ${f.support} |`),
    "",
    "## Decisions (rows expected, columns actual)",
    "",
    `| Expected | ${outcomeColumns.join(" | ")} |`,
    `|---|${outcomeColumns.map(() => "---").join("|")}|`,
    ...Object.entries(m.confusion).map(
      ([e, row]) => `| ${e} | ${outcomeColumns.map((a) => row[a] ?? 0).join(" | ")} |`
    ),
    "",
    "## Documents",
    "",
    "| Document | Expected | Actual | Cost |",
    "|---|---|---|---|",
    ...outcomes.map((o) => {
      const actual = o.actualDecision === o.expectedDecision ? o.actualDecision : `**${o.actualDecision}**`
      return `| ${o.id} | ${o.expectedDecision} | ${actual}${o.error ? ` (${o.error})` : ""} | $${o.costUsd.toFixed(4)} |`
    }),
    ""
  )
  if (r.notes.length > 0) lines.push("## Notes", "", ...r.notes.map((n) => `- ${n}`), "")
  return `${lines.join("\n")}\n`
}
