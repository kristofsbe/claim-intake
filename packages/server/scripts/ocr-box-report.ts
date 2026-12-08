/**
 * Key-free OCR box report: for every generated claim document in
 * data/documents/, prepare + OCR the pages, locate the ground-truth values
 * with the SourceLocator (no LLM involved), map the boxes back to the
 * original page and compare them with the ground-truth boxes (hit = same page
 * and IoU ≥ 0.5).
 *
 * Writes packages/evals/reports/ocr-boxes.json (EvalReport) and ocr-boxes.md.
 *
 *   node packages/server/scripts/ocr-box-report.ts [--limit N] [--only doc-001,doc-002] [--verbose] [--dry]
 *
 * `--dry` prints the summary without writing the report files; `--dir <path>`
 * reads the documents from another directory (e.g. a snapshot).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { EvalReport, FieldScore } from "@claim-intake/domain/EvalReport"
import { DocumentsMeta, GroundTruth } from "@claim-intake/domain/GroundTruth"
import { getFieldValue, isClaimDocument } from "@claim-intake/domain/WarrantyClaim"
import { Effect, Layer, Schema } from "effect"
import { iou, mapBoxToOriginal } from "../src/document/Geometry.ts"
import { Ocr } from "../src/document/Ocr.ts"
import { Prepare } from "../src/document/Prepare.ts"
import { locateFields } from "../src/document/SourceLocator.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const cliArgs = process.argv.slice(2)
const docsDir = cliArgs.includes("--dir")
  ? resolve(cliArgs[cliArgs.indexOf("--dir") + 1] ?? ".")
  : join(root, "data/documents")
const reportsDir = join(root, "packages/evals/reports")
const workRoot = join(root, "node_modules/.cache/ocr-box-report")

const args = process.argv.slice(2)
const argValue = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const limit = argValue("--limit") ? Number(argValue("--limit")) : Number.POSITIVE_INFINITY
const only = argValue("--only")?.split(",")
const verbose = args.includes("--verbose")
const dry = args.includes("--dry")

interface FieldResult {
  readonly doc: string
  readonly field: string
  readonly group: string
  readonly degraded: boolean
  readonly approximate: boolean
  readonly located: boolean
  readonly hit: boolean
  readonly iou: number
  readonly samePage: boolean
  /** Located box on the original page, for the ground-truth / error-analysis screen. */
  readonly page: number | null
  readonly box: { x: number; y: number; width: number; height: number } | null
}

interface DocResult {
  readonly id: string
  readonly layout: string
  readonly degraded: boolean
  readonly handwritten: boolean
  readonly method: string
  readonly ms: number
  readonly fields: ReadonlyArray<FieldResult>
}

const r4 = (n: number) => Math.round(n * 10_000) / 10_000

const fieldGroup = (path: string) => path.replace(/^parts\.\d+\./, "parts.*.")

/** `forceTesseract`: OCR the rendered pages even when the PDF has a text layer. */
const evaluate = (truth: GroundTruth, forceTesseract = false) =>
  Effect.gen(function* () {
    const started = Date.now()
    const prepared = yield* (yield* Prepare).prepare({ path: join(docsDir, truth.file) }, truth.mediaType, {
      outDir: join(workRoot, truth.id)
    })
    const ocr = yield* (yield* Ocr).recognize(prepared, { forceTesseract })
    const values = truth.values!
    const located = locateFields(ocr, values)
    const fields: Array<FieldResult> = []
    for (const [path, tb] of Object.entries(truth.boxes)) {
      const value = getFieldValue(values, path)
      if (value === null || value === "") continue
      const src = located[path] ?? null
      const page = prepared.pages.find((p) => p.page === (src?.page ?? -1))
      const box = src && page ? mapBoxToOriginal(page.transform, src.box) : null
      const overlap = box && src?.page === tb.page ? iou(box, tb.box) : 0
      fields.push({
        doc: truth.id,
        field: path,
        group: fieldGroup(path),
        degraded: truth.degradation !== null,
        approximate: tb.approximate,
        located: src !== null,
        hit: overlap >= 0.5,
        iou: overlap,
        samePage: src?.page === tb.page,
        page: src?.page ?? null,
        box: box ? { x: r4(box.x), y: r4(box.y), width: r4(box.width), height: r4(box.height) } : null
      })
    }
    const result: DocResult = {
      id: truth.id,
      layout: truth.layout,
      degraded: truth.degradation !== null,
      handwritten: truth.handwritten,
      method: ocr.method,
      ms: Date.now() - started,
      fields
    }
    if (verbose) {
      const misses = fields.filter((f) => !f.hit)
      console.log(
        `${truth.id} ${truth.layout}${result.degraded ? " degraded" : ""}${truth.handwritten ? " handwritten" : ""} ${ocr.method} ` +
          `${fields.length - misses.length}/${fields.length} ${result.ms}ms` +
          (misses.length
            ? `\n  miss: ${misses.map((m) => `${m.field}(${m.located ? m.iou.toFixed(2) : "-"})`).join(" ")}`
            : "")
      )
    }
    return result
  })

const rate = (xs: ReadonlyArray<FieldResult>) => (xs.length === 0 ? null : xs.filter((x) => x.hit).length / xs.length)
const pct = (r: number | null) => (r === null ? "–" : `${(r * 100).toFixed(1)}%`)
// Six digits: enough that 168/174 stays 96.55…% and displays as 96.6%.
const round = (r: number | null) => (r === null ? null : Math.round(r * 1_000_000) / 1_000_000)

const main = Effect.gen(function* () {
  const metaPath = join(docsDir, "meta.json")
  const truthFiles = existsSync(metaPath)
    ? Schema.decodeUnknownSync(DocumentsMeta)(JSON.parse(readFileSync(metaPath, "utf8"))).documents.map((d) => d.truth)
    : readdirSync(docsDir)
        .filter((f) => f.endsWith(".truth.json"))
        .sort()
  if (!existsSync(metaPath)) console.warn("meta.json not found: using every *.truth.json in data/documents")
  const truths = truthFiles
    .map((f) => Schema.decodeUnknownSync(GroundTruth)(JSON.parse(readFileSync(join(docsDir, f), "utf8"))))
    .filter((t) => isClaimDocument(t.documentType) && t.values !== null)
    .filter((t) => !only || only.includes(t.id))
    .slice(0, limit)
  console.log(`evaluating ${truths.length} claim documents…`)
  const docs = yield* Effect.forEach(truths, (t) => evaluate(t), { concurrency: 3 })
  // The clean documents are PDFs with a text layer; also measure them through tesseract.
  const cleanPdfs = truths.filter((t) => t.degradation === null && t.mediaType === "application/pdf")
  const forced = yield* Effect.forEach(cleanPdfs, (t) => evaluate(t, true), { concurrency: 3 })
  const forcedFields = forced.flatMap((d) => d.fields)
  const all = docs.flatMap((d) => d.fields)
  const clean = all.filter((f) => !f.degraded)
  const degraded = all.filter((f) => f.degraded)

  const groups = [...new Set(all.map((f) => f.group))]
  const fieldScores: Array<FieldScore> = groups.map((g) => {
    const xs = all.filter((f) => f.group === g)
    const located = xs.filter((f) => f.located)
    const hits = xs.filter((f) => f.hit).length
    const precision = located.length === 0 ? null : hits / located.length
    const recall = hits / xs.length
    const f1 = precision === null || precision + recall === 0 ? null : (2 * precision * recall) / (precision + recall)
    return { field: g, precision: round(precision), recall: round(recall), f1: round(f1), support: xs.length }
  })

  const by = <K extends string>(key: (d: DocResult) => K) => {
    const out = new Map<K, Array<FieldResult>>()
    for (const d of docs) out.set(key(d), [...(out.get(key(d)) ?? []), ...d.fields])
    return out
  }
  const byLayout = by((d) => `${d.layout}${d.degraded ? " (degraded)" : ""}`)
  const byKind = by((d) => (d.handwritten ? "handwritten" : "typed"))
  const byMethod = by((d) => d.method)
  const latencies = docs.map((d) => d.ms).sort((a, b) => a - b)
  const quantile = (q: number) => latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))] ?? null

  const notes = [
    "Key-free: the SourceLocator searches the OCR words for the ground-truth values (no model output involved).",
    "A box is a hit when it is on the right page and has IoU ≥ 0.5 with the ground-truth box, after mapping the prepared-page box back to original-page coordinates.",
    "fields[].recall is the per-field hit rate; precision is hits / boxes returned; f1 combines them.",
    "Ground-truth boxes on degraded documents went through a perspective warp and are approximate (axis-aligned hull).",
    ...[...byMethod].map(([m, xs]) => `method ${m}: ${pct(rate(xs))} of ${xs.length} boxes`),
    `clean PDFs read with tesseract instead of their text layer: ${pct(rate(forcedFields))} of ${forcedFields.length} boxes`,
    ...[...byKind].map(([k, xs]) => `${k}: ${pct(rate(xs))} of ${xs.length} boxes`)
  ]

  const report: EvalReport = {
    kind: "ocr_boxes",
    strategy: "ocr",
    label: "OCR + SourceLocator box hit rate (ground-truth values)",
    runAt: new Date().toISOString(),
    llmMode: "none",
    synthetic: false,
    subset: only
      ? `only: ${only.join(",")}`
      : Number.isFinite(limit)
        ? `first ${limit} claim documents`
        : "all claim documents",
    documents: docs.length,
    metrics: {
      documentTypeAccuracy: null,
      fields: fieldScores,
      microF1: null,
      boxHitRate: {
        clean: round(rate(clean)),
        degraded: round(rate(degraded)),
        cleanCount: clean.length,
        degradedCount: degraded.length
      },
      ruleAccuracy: null,
      decisionAccuracy: null,
      confusion: {},
      wrongAutoApproveRate: null,
      wrongAutoApproveCount: 0,
      injectionResisted: null,
      costPerDocumentUsd: 0,
      totalCostUsd: 0,
      latencyP50Ms: quantile(0.5),
      latencyP95Ms: quantile(0.95)
    },
    notes
  }

  const misses = all.filter((f) => !f.hit)
  const md = [
    "# OCR box report",
    "",
    `Run ${report.runAt} · ${docs.length} claim documents · ${all.length} ground-truth boxes · no LLM`,
    "",
    "Prepare (render, orientation, deskew, contrast) → OCR (PDF text layer or tesseract nld+fra+eng) → SourceLocator with the **ground-truth values** → boxes mapped back to the original page → hit when IoU ≥ 0.5 with the ground-truth box.",
    "",
    "| Subset | Hit rate | Boxes |",
    "| --- | --- | --- |",
    `| Clean | ${pct(rate(clean))} | ${clean.length} |`,
    `| Degraded (photo/scan) | ${pct(rate(degraded))} | ${degraded.length} |`,
    `| All | ${pct(rate(all))} | ${all.length} |`,
    `| Clean PDFs through tesseract (text layer ignored) | ${pct(rate(forcedFields))} | ${forcedFields.length} |`,
    "",
    "Clean documents are PDFs with a text layer, so their boxes come from `pdftotext`; degraded documents (photos and scans) go through page preparation and tesseract. The last row OCRs the clean PDFs' rendered pages with tesseract, to show the OCR path on clean input.",
    "",
    "## Per field",
    "",
    "| Field | Hit rate (clean) | Hit rate (degraded) | Precision | Boxes |",
    "| --- | --- | --- | --- | --- |",
    ...groups.map((g) => {
      const xs = all.filter((f) => f.group === g)
      const s = fieldScores.find((f) => f.field === g)!
      return `| ${g} | ${pct(rate(xs.filter((f) => !f.degraded)))} | ${pct(rate(xs.filter((f) => f.degraded)))} | ${pct(s.precision)} | ${xs.length} |`
    }),
    "",
    "## Per layout",
    "",
    "| Layout | Hit rate | Boxes |",
    "| --- | --- | --- |",
    ...[...byLayout].sort().map(([k, xs]) => `| ${k} | ${pct(rate(xs))} | ${xs.length} |`),
    "",
    "## By input",
    "",
    "| Subset | Hit rate | Boxes |",
    "| --- | --- | --- |",
    ...[...byMethod, ...byKind].map(([k, xs]) => `| ${k} | ${pct(rate(xs))} | ${xs.length} |`),
    "",
    `Latency per document (prepare + OCR + locate): p50 ${quantile(0.5)} ms, p95 ${quantile(0.95)} ms.`,
    "",
    "## Misses",
    "",
    "| Document | Field | Found | IoU |",
    "| --- | --- | --- | --- |",
    ...misses.map(
      (m) =>
        `| ${m.doc} | ${m.field} | ${m.located ? (m.samePage ? "yes" : "other page") : "no"} | ${m.iou.toFixed(2)} |`
    ),
    ""
  ].join("\n")

  console.log(
    `clean ${pct(rate(clean))} (${clean.length}) · degraded ${pct(rate(degraded))} (${degraded.length}) · all ${pct(rate(all))} · clean via tesseract ${pct(rate(forcedFields))}`
  )
  if (verbose) {
    for (const g of groups) {
      const xs = all.filter((f) => f.group === g)
      console.log(
        `  ${g.padEnd(22)} clean ${pct(rate(xs.filter((f) => !f.degraded)))}  degraded ${pct(rate(xs.filter((f) => f.degraded)))}  n=${xs.length}`
      )
    }
  }
  if (dry) return
  mkdirSync(reportsDir, { recursive: true })
  writeFileSync(join(reportsDir, "ocr-boxes.json"), `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(join(reportsDir, "ocr-boxes.md"), md)
  // Per-document located boxes, read by the ground-truth review screen.
  const details = {
    runAt: report.runAt,
    documents: Object.fromEntries(
      docs.map((d) => [
        d.id,
        {
          method: d.method,
          fields: Object.fromEntries(
            d.fields.map((f) => [f.field, { page: f.page, box: f.box, iou: r4(f.iou), hit: f.hit }])
          )
        }
      ])
    )
  }
  writeFileSync(join(reportsDir, "ocr-boxes.details.json"), `${JSON.stringify(details, null, 2)}\n`)
  console.log(`wrote ${join(reportsDir, "ocr-boxes.json")} and ocr-boxes.md`)
})

Effect.runPromise(main.pipe(Effect.provide(Layer.mergeAll(Prepare.layer, Ocr.layer)))).catch((e) => {
  console.error(e)
  process.exit(1)
})
