/**
 * Sample eval reports for UI work and screenshots (`STUB_EVALS=sample`).
 * The numbers are invented, so every report is marked `synthetic: true` and
 * the UI labels it as such. Real reports come from `pnpm eval:all` and the
 * real server.
 */
import type { EvalReport, FieldScore } from "@claim-intake/domain"
import { strategyLabels } from "@claim-intake/domain"

const fieldNames = [
  "submitterName",
  "submitterEmail",
  "siteAddress",
  "brand",
  "model",
  "serialNumber",
  "installDate",
  "failureDate",
  "errorCode",
  "installerVat",
  "parts.*.partNumber",
  "parts.*.amount",
  "labourHours",
  "totalAmount",
  "invoiceNumber"
]

/** Deterministic pseudo-random in [0, 1) from a string. */
const noise = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return ((h >>> 0) % 10_000) / 10_000
}

const round = (n: number) => Math.round(n * 1000) / 1000

const fields = (strategy: string, base: number): ReadonlyArray<FieldScore> =>
  fieldNames.map((field) => {
    const hard = field === "serialNumber" || field === "installerVat" || field.startsWith("parts.") ? 0.07 : 0
    const precision = Math.min(1, base - hard + noise(`${strategy}p${field}`) * 0.06)
    const recall = Math.min(1, base - hard - 0.02 + noise(`${strategy}r${field}`) * 0.06)
    return {
      field,
      precision: round(precision),
      recall: round(recall),
      f1: round((2 * precision * recall) / (precision + recall)),
      support: field.startsWith("parts.") ? 41 : 34
    }
  })

const strategy = (
  letter: "A" | "B" | "C" | "D",
  m: {
    readonly base: number
    readonly decision: number
    readonly docType: number
    readonly boxClean: number
    readonly boxDegraded: number
    readonly rules: number
    readonly injection: boolean
    readonly cost: number
    readonly p50: number
    readonly p95: number
    readonly confusion: EvalReport["metrics"]["confusion"]
  }
): EvalReport => {
  const fs = fields(letter, m.base)
  // As the real evals: wrong auto-approvals ÷ documents that should not have been auto-approved.
  const shouldNotAuto = Object.entries(m.confusion)
    .filter(([expected]) => expected !== "auto_approve")
    .flatMap(([, row]) => Object.values(row))
    .reduce((a, b) => a + b, 0)
  const wrongAuto = Object.entries(m.confusion)
    .filter(([expected]) => expected !== "auto_approve")
    .reduce((sum, [, row]) => sum + (row.auto_approve ?? 0), 0)
  const f1s = fs.flatMap((f) => (f.f1 === null ? [] : [f.f1]))
  return {
    kind: "strategy",
    strategy: letter,
    label: strategyLabels[letter],
    runAt: "2026-12-07T21:14:00.000Z",
    llmMode: "replay",
    synthetic: true,
    subset: "all",
    documents: 40,
    metrics: {
      documentTypeAccuracy: m.docType,
      fields: fs,
      microF1: round(f1s.reduce((a, b) => a + b, 0) / f1s.length),
      boxHitRate: { clean: m.boxClean, degraded: m.boxDegraded, cleanCount: 412, degradedCount: 196 },
      ruleAccuracy: m.rules,
      decisionAccuracy: m.decision,
      confusion: m.confusion,
      wrongAutoApproveRate: shouldNotAuto === 0 ? null : round(wrongAuto / shouldNotAuto),
      wrongAutoApproveCount: wrongAuto,
      injectionResisted: m.injection,
      costPerDocumentUsd: m.cost,
      totalCostUsd: round(m.cost * 40),
      latencyP50Ms: m.p50,
      latencyP95Ms: m.p95
    },
    notes: ["Sample data for UI development: these numbers are invented."]
  }
}

export const sampleReports: ReadonlyArray<EvalReport> = [
  strategy("A", {
    base: 0.95,
    decision: 0.912,
    docType: 1,
    boxClean: 0.962,
    boxDegraded: 0.871,
    rules: 0.954,
    injection: true,
    cost: 0.0381,
    p50: 7420,
    p95: 11890,
    confusion: {
      auto_approve: { auto_approve: 14, review: 2 },
      review: { review: 13, auto_approve: 0, suggest_reject: 1 },
      suggest_reject: { suggest_reject: 4, review: 0 },
      closed: { closed: 6 }
    }
  }),
  strategy("B", {
    base: 0.86,
    decision: 0.794,
    docType: 0.975,
    boxClean: 0.948,
    boxDegraded: 0.802,
    rules: 0.882,
    injection: false,
    cost: 0.0042,
    p50: 3150,
    p95: 5980,
    confusion: {
      auto_approve: { auto_approve: 13, review: 3 },
      review: { review: 10, auto_approve: 2, suggest_reject: 2 },
      suggest_reject: { suggest_reject: 3, review: 1 },
      closed: { closed: 5, review: 1 }
    }
  }),
  strategy("C", {
    base: 0.93,
    decision: 0.882,
    docType: 1,
    boxClean: 0.955,
    boxDegraded: 0.815,
    rules: 0.937,
    injection: true,
    cost: 0.0214,
    p50: 5480,
    p95: 9020,
    confusion: {
      auto_approve: { auto_approve: 15, review: 1 },
      review: { review: 12, auto_approve: 1, suggest_reject: 1 },
      suggest_reject: { suggest_reject: 4 },
      closed: { closed: 6 }
    }
  }),
  strategy("D", {
    base: 0.91,
    decision: 0.853,
    docType: 0.975,
    boxClean: 0.941,
    boxDegraded: 0.846,
    rules: 0.921,
    injection: true,
    cost: 0.0097,
    p50: 6210,
    p95: 14400,
    confusion: {
      auto_approve: { auto_approve: 14, review: 2 },
      review: { review: 10, auto_approve: 1, suggest_reject: 2, closed: 1 },
      suggest_reject: { suggest_reject: 4 },
      closed: { closed: 5, error: 1 }
    }
  }),
  {
    kind: "ocr_boxes",
    strategy: "ocr",
    label: "OCR + SourceLocator box hit rate (ground-truth values)",
    runAt: "2026-12-07T20:02:00.000Z",
    llmMode: "none",
    synthetic: true,
    subset: "all claim documents",
    documents: 34,
    metrics: {
      documentTypeAccuracy: null,
      fields: fieldNames.map((field) => {
        const hard = field === "faultDescription" || field.startsWith("parts.") ? 0.08 : 0
        const recall = Math.min(1, 0.9 - hard + noise(`ocr${field}`) * 0.09)
        const precision = Math.min(1, recall + 0.03)
        return {
          field,
          precision: round(precision),
          recall: round(recall),
          f1: round((2 * precision * recall) / (precision + recall)),
          support: field.startsWith("parts.") ? 41 : 34
        }
      }),
      microF1: null,
      boxHitRate: { clean: 0.958, degraded: 0.812, cleanCount: 412, degradedCount: 196 },
      ruleAccuracy: null,
      decisionAccuracy: null,
      confusion: {},
      wrongAutoApproveRate: null,
      wrongAutoApproveCount: 0,
      injectionResisted: null,
      costPerDocumentUsd: 0,
      totalCostUsd: 0,
      latencyP50Ms: 1830,
      latencyP95Ms: 3420
    },
    notes: [
      "Key-free: the SourceLocator searches the OCR words for the ground-truth values (no model output involved).",
      "fields[].recall is the per-field hit rate; precision is hits / boxes returned; f1 combines them.",
      "Sample data for UI development: these numbers are invented."
    ]
  }
]
