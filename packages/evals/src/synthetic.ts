/**
 * Builds synthetic cassettes (cassettes/synthetic/<sha256>.json) from the
 * generator's ground truth, so the UI, the workflow and the eval runner work
 * end to end without an API key (`LLM_MODE=fake`).
 *
 * These are NOT model outputs. They are the ground truth with deterministic,
 * realistic imperfections injected: a few wrong or missing fields (more on
 * degraded and handwritten documents, more for the OCR + small-model
 * strategy), lower classification confidence on degraded pages, and made-up
 * token counts and latencies in a plausible range. The morning session
 * replaces them with real recordings (cassettes/recorded/).
 *
 *   node packages/evals/src/synthetic.ts
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  type DocumentType,
  type ExtractionStrategy,
  fieldPaths,
  type GroundTruth,
  getFieldValue,
  setFieldValue,
  type WarrantyClaim
} from "@claim-intake/domain"
import { repoRoot } from "@claim-intake/server/config/AppConfig"
import { HAIKU, SONNET } from "@claim-intake/server/llm/DocumentAi"
import type { CassetteEntry, SyntheticFile } from "@claim-intake/server/llm/LlmGateway"
import { CLASSIFY_VERSION, EXTRACT_VERSION } from "@claim-intake/server/llm/Prompts"
import { type DatasetDocument, loadDataset } from "./Dataset.ts"

/** Small deterministic PRNG (mulberry32) seeded from a string. */
export const rng = (seed: string) => {
  let h = 1779033703 ^ seed.length
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  let a = h >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface StrategyProfile {
  readonly model: string
  readonly cleanError: number
  readonly degradedError: number
  readonly handwrittenExtra: number
  readonly latency: readonly [number, number]
}

const profiles: Record<ExtractionStrategy, StrategyProfile> = {
  A: { model: SONNET, cleanError: 0.01, degradedError: 0.04, handwrittenExtra: 0.02, latency: [6000, 11000] },
  B: { model: HAIKU, cleanError: 0.03, degradedError: 0.12, handwrittenExtra: 0.12, latency: [1500, 3500] },
  C: { model: SONNET, cleanError: 0.02, degradedError: 0.09, handwrittenExtra: 0.1, latency: [4000, 7000] },
  D: {
    model: "google/gemini-3-flash",
    cleanError: 0.015,
    degradedError: 0.05,
    handwrittenExtra: 0.03,
    latency: [4000, 8000]
  }
}

const lookalike: Record<string, string> = { "0": "O", "1": "I", "5": "S", "8": "B" }

/** One plausible mistake for a value, by field type. */
export const corrupt = (path: string, value: string | number, r: () => number): string | number | null => {
  const roll = r()
  if (roll < 0.25) return null // missed
  if (typeof value === "number") {
    return roll < 0.6
      ? Math.round(value * 10 * 100) / 100
      : Math.round((value + (r() < 0.5 ? -1 : 1) * Math.max(1, Math.round(value * 0.1))) * 100) / 100
  }
  if (/Date$/.test(path) && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-")
    // Day/month swap when it is still a valid date, else a digit slip in the day.
    return Number(d) <= 12 && d !== m
      ? `${y}-${d}-${m}`
      : `${y}-${m}-${String(Math.min(28, Number(d) + 1)).padStart(2, "0")}`
  }
  if (path === "serialNumber" || path === "installerVat" || path === "invoiceNumber" || path.endsWith("partNumber")) {
    const chars = [...value]
    const digits = chars.flatMap((c, i) => (c in lookalike ? [i] : /\d/.test(c) ? [i] : []))
    if (digits.length === 0) return null
    const i = digits[Math.floor(r() * digits.length)]!
    const c = chars[i]!
    chars[i] = lookalike[c] ?? String((Number(c) + 3) % 10)
    return chars.join("")
  }
  // Text: truncate or drop a word.
  const words = value.split(" ")
  return words.length > 2 ? words.slice(0, -1).join(" ") : `${value.slice(0, Math.max(1, value.length - 2))}`
}

export const syntheticExtraction = (doc: DatasetDocument, strategy: ExtractionStrategy) => {
  const truth = doc.truth.values as WarrantyClaim
  const p = profiles[strategy]
  const r = rng(`${doc.truth.id}:${strategy}`)
  const errorRate = (doc.degraded ? p.degradedError : p.cleanError) + (doc.truth.handwritten ? p.handwrittenExtra : 0)
  let claim = truth
  const uncertain: Array<string> = []
  for (const path of fieldPaths(truth)) {
    const value = getFieldValue(truth, path)
    if (value === null) continue
    if (r() < errorRate) {
      claim = setFieldValue(claim, path, corrupt(path, value, r))
      if (r() < 0.5) uncertain.push(path)
    }
  }
  // Degraded pages: the model says it's unsure about one more field.
  if (doc.degraded && r() < 0.6) {
    const paths = fieldPaths(truth).filter((x) => getFieldValue(truth, x) !== null)
    const pick = paths[Math.floor(r() * paths.length)]
    if (pick && !uncertain.includes(pick)) uncertain.push(pick)
  }
  return { claim, uncertainFields: uncertain }
}

export const syntheticClassification = (doc: DatasetDocument) => {
  const r = rng(`${doc.truth.id}:classify`)
  const t = doc.truth
  const base = doc.degraded ? 0.8 + r() * 0.15 : 0.93 + r() * 0.06
  const confidence = Math.round((t.handwritten ? base - 0.04 : base) * 100) / 100
  const reasons: Record<DocumentType, string> = {
    claim_form: "A filled-in warranty claim form with appliance, serial and parts sections.",
    letter_claim: "A letter describing a failed appliance and asking for warranty cover.",
    invoice: "An invoice with line items and totals, no warranty request.",
    appliance_photo: "A photo of an appliance nameplate; no written claim.",
    other: "Correspondence unrelated to a warranty claim."
  }
  return { documentType: t.documentType, confidence, reason: reasons[t.documentType] }
}

const entry = (
  doc: DatasetDocument,
  step: "classify" | "extract",
  model: string,
  promptVersion: string,
  strategy: string | null,
  output: unknown,
  usage: { inputTokens: number; outputTokens: number },
  latencyMs: number
): CassetteEntry => ({
  kind: "synthetic",
  key: `synthetic:${doc.sha256.slice(0, 16)}:${step}:${strategy ?? "-"}`,
  step,
  model,
  promptVersion,
  documentSha256: doc.sha256,
  strategy,
  recordedAt: "synthetic",
  output,
  usage,
  latencyMs
})

export const buildSyntheticFile = (doc: DatasetDocument): SyntheticFile => {
  const r = rng(`${doc.truth.id}:usage`)
  const pages = doc.truth.pages
  const between = (lo: number, hi: number) => Math.round(lo + r() * (hi - lo))
  const classify = entry(
    doc,
    "classify",
    HAIKU,
    CLASSIFY_VERSION,
    null,
    syntheticClassification(doc),
    { inputTokens: between(1900, 2600), outputTokens: between(60, 120) },
    between(700, 1600)
  )
  const extract: Record<string, CassetteEntry> = {}
  if (doc.isClaim && doc.truth.values) {
    for (const s of ["A", "B", "C", "D"] as const) {
      const vision = s === "A" || s === "D"
      const p = profiles[s]
      extract[s] = entry(
        doc,
        "extract",
        p.model,
        EXTRACT_VERSION,
        s,
        syntheticExtraction(doc, s),
        {
          inputTokens: vision ? 1300 + pages * between(1500, 1650) : 1300 + pages * between(700, 1300),
          outputTokens: between(550, 900)
        },
        between(p.latency[0], p.latency[1])
      )
    }
  }
  return {
    documentSha256: doc.sha256,
    documentId: doc.truth.id,
    note: "SYNTHETIC: generated from ground truth with injected errors (packages/evals/src/synthetic.ts). Not a model output.",
    classify,
    extract
  }
}

export const writeSynthetic = (docs: ReadonlyArray<DatasetDocument>) => {
  const dir = join(repoRoot, "cassettes", "synthetic")
  mkdirSync(dir, { recursive: true })
  for (const doc of docs) {
    writeFileSync(join(dir, `${doc.sha256}.json`), `${JSON.stringify(buildSyntheticFile(doc), null, 2)}\n`)
  }
  writeFileSync(
    join(dir, "README.md"),
    "# Synthetic cassettes\n\nGenerated by `pnpm synthetic` from the ground truth in `data/documents/` with deterministic, injected errors.\nThey let the demo, the workflow and the eval runner run without an API key (`LLM_MODE=fake`).\n**They are not model outputs and their numbers are not results.** Real recordings live in `cassettes/recorded/` (`pnpm record`).\n"
  )
  return dir
}

if (import.meta.main) {
  const docs = loadDataset(join(repoRoot, "data"))
  const dir = writeSynthetic(docs)
  console.log(`Wrote ${docs.length} synthetic cassettes to ${dir}`)
}

export type { GroundTruth }
