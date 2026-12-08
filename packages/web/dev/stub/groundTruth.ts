/**
 * The stub's ground-truth review: the real dataset in `data/documents/`
 * (truth JSON + `meta.json`), with edits and confirmations kept in memory, so
 * the repo is never written. Existing `<id>.review.json` sidecars seed the
 * review state. Mirrors the server's `GroundTruthStore`.
 *
 * Page images are the ORIGINAL pages, rendered on first use into the stub's
 * temp directory: PDFs with `pdftoppm -r 110 -singlefile`, images with
 * `magick … png:`.
 *
 * Comparisons come from `packages/evals/reports/ocr-boxes.details.json` and
 * `strategy-*.json` (real and `synthetic/`), read on each request because
 * the evals rewrite them.
 */
import { execFile } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import {
  type Comparison,
  DocumentsMeta,
  emptyClaim,
  type FieldChange,
  fieldPaths,
  GroundTruth,
  type GroundTruthDetail,
  type GroundTruthList,
  GroundTruthNotFound,
  getFieldValue,
  InvalidGroundTruth,
  isClaimDocument,
  LabelEditingDisabled,
  type LocatedBox,
  type ReviewEntry,
  ReviewSidecar,
  ruleIds,
  type SaveGroundTruth,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Effect, Schema } from "effect"
import { imageSize, workDir } from "./documents.ts"
import { dataDir } from "./reference.ts"

const docsDir = join(dataDir, "documents")
const reportsDir = join(import.meta.dirname, "..", "..", "..", "evals", "reports")
const run = promisify(execFile)

/** `STUB_LABEL_EDITING=0` simulates a server started without LABEL_EDITING=true; e2e switches it with `/__reset`. */
let labelEditing = process.env.STUB_LABEL_EDITING !== "0"
export const isLabelEditing = () => labelEditing

interface State {
  truth: GroundTruth
  reviewed: boolean
  reviewedAt: string | null
  history: Array<ReviewEntry>
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"))

const loadMeta = (): DocumentsMeta | null => {
  try {
    return Schema.decodeUnknownSync(DocumentsMeta)(readJson(join(docsDir, "meta.json")))
  } catch {
    return null
  }
}

let meta = loadMeta()
const states = new Map<string, State>()

const load = () => {
  states.clear()
  meta = loadMeta()
  for (const d of meta?.documents ?? []) {
    try {
      const truth = Schema.decodeUnknownSync(GroundTruth)(readJson(join(docsDir, d.truth)))
      const sidecarPath = join(docsDir, `${d.id}.review.json`)
      const sidecar = existsSync(sidecarPath)
        ? Schema.decodeUnknownSync(ReviewSidecar)(readJson(sidecarPath))
        : { reviewed_by_human: false, reviewed_at: null, history: [] }
      states.set(d.id, {
        truth,
        reviewed: sidecar.reviewed_by_human,
        reviewedAt: sidecar.reviewed_at,
        history: [...sidecar.history]
      })
    } catch (error) {
      console.warn(`stub: skipped ground truth ${d.id}: ${String(error).slice(0, 160)}`)
    }
  }
}
load()

/** Restores the files' state, dropping in-memory edits; `editing` switches label editing. */
export const reset = (editing?: boolean) => {
  load()
  labelEditing = editing ?? process.env.STUB_LABEL_EDITING !== "0"
}

const ids = () => (meta?.documents ?? []).map((d) => d.id).filter((id) => states.has(id))

// ---------------------------------------------------------------------------
// Page images

const pageFile = (id: string, page: number) => join(workDir, `gt-${id}-${page}.png`)

/** Renders (once) and returns the original page as PNG bytes. */
export const pageImage = async (id: string, page: number): Promise<Uint8Array | null> => {
  const state = states.get(id)
  if (state === undefined || !Number.isInteger(page) || page < 1 || page > state.truth.pages) return null
  const out = pageFile(id, page)
  if (!existsSync(out)) {
    const source = join(docsDir, state.truth.file)
    try {
      if (state.truth.mediaType === "application/pdf") {
        const p = String(page)
        await run("pdftoppm", ["-r", "110", "-png", "-f", p, "-l", p, "-singlefile", source, out.slice(0, -4)])
      } else {
        await run("magick", [`${source}[0]`, "-strip", `png:${out}`])
      }
    } catch (error) {
      console.warn(`stub: could not render ${id} page ${page}: ${String(error).slice(0, 160)}`)
      return null
    }
  }
  return new Uint8Array(await readFile(out))
}

// ---------------------------------------------------------------------------
// Comparisons

interface StrategyDoc {
  readonly id: string
  readonly predictedType?: string | null
  readonly actualDecision?: string | null
  readonly error?: string | null
  readonly values?: WarrantyClaim | null
  readonly boxes?: Record<string, LocatedBox | null>
  readonly rules?: ReadonlyArray<{ rule: string; status: string }> | null
}

const tryJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch {
    return null
  }
}

const comparisonsFor = async (id: string): Promise<Array<Comparison>> => {
  const out: Array<Comparison> = []
  const ocr = (await tryJson(join(reportsDir, "ocr-boxes.details.json"))) as {
    runAt?: string
    documents?: Record<
      string,
      { method?: string; fields?: Record<string, { page: number | null; box: LocatedBox["box"] | null }> }
    >
  } | null
  const doc = ocr?.documents?.[id]
  if (ocr !== null && doc !== undefined) {
    out.push({
      source: "ocr",
      label: `OCR + SourceLocator, no model (${doc.method === "pdf_text" ? "PDF text layer" : "tesseract"})`,
      kind: "ocr_boxes",
      synthetic: false,
      runAt: ocr.runAt ?? "",
      values: null,
      boxes: Object.fromEntries(
        Object.entries(doc.fields ?? {}).map(([path, f]) => [
          path,
          f.box && f.page !== null ? { page: f.page, box: f.box } : null
        ])
      ),
      predictedType: null,
      decision: null,
      rules: null,
      error: null
    })
  }
  for (const [folder, synthetic] of [
    [reportsDir, false],
    [join(reportsDir, "synthetic"), true]
  ] as const) {
    const files = existsSync(folder)
      ? readdirSync(folder)
          .filter((f) => /^strategy-[A-D]\.json$/.test(f))
          .sort()
      : []
    for (const f of files) {
      const report = (await tryJson(join(folder, f))) as {
        strategy?: string
        label?: string
        runAt?: string
        synthetic?: boolean
        documentsDetail?: ReadonlyArray<StrategyDoc>
      } | null
      const d = report?.documentsDetail?.find((x) => x.id === id)
      if (report === null || d === undefined) continue
      const isSynthetic = report.synthetic ?? synthetic
      out.push({
        source: `${synthetic ? "synthetic-" : ""}strategy-${report.strategy ?? f.slice(9, 10)}`,
        label: `Strategy ${report.strategy ?? "?"}: ${report.label ?? ""}${isSynthetic ? " (synthetic, not a result)" : ""}`,
        kind: "strategy",
        synthetic: isSynthetic,
        runAt: report.runAt ?? "",
        values: d.values ?? null,
        boxes: d.boxes ?? {},
        predictedType: d.predictedType ?? null,
        decision: d.actualDecision ?? null,
        rules: d.rules ?? null,
        error: d.error ?? null
      })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// The API

export const list = (): GroundTruthList => {
  const documents = ids().map((id) => {
    const { truth: t, reviewed, reviewedAt } = states.get(id)!
    return {
      id: t.id,
      file: t.file,
      mediaType: t.mediaType,
      pages: t.pages,
      documentType: t.documentType,
      layout: t.layout,
      templateLanguage: t.templateLanguage,
      fillLanguage: t.fillLanguage,
      degraded: t.degradation !== null,
      handwritten: t.handwritten,
      expectedDecision: t.expectedDecision,
      tags: t.tags,
      reviewed,
      reviewedAt
    }
  })
  const reviewed = documents.filter((d) => d.reviewed).length
  return {
    documents,
    reviewed,
    total: documents.length,
    allReviewed: documents.length > 0 && reviewed === documents.length,
    labelEditing
  }
}

const detail = async (id: string): Promise<GroundTruthDetail | null> => {
  const state = states.get(id)
  if (state === undefined) return null
  const order = ids()
  const index = order.indexOf(id)
  const pages = await Promise.all(
    Array.from({ length: state.truth.pages }, async (_, i) => {
      const png = await pageImage(id, i + 1)
      const size = png === null ? undefined : imageSize(png)
      return { page: i + 1, width: size?.width ?? 1240, height: size?.height ?? 1754 }
    })
  )
  return {
    truth: state.truth,
    reviewed: state.reviewed,
    reviewedAt: state.reviewedAt,
    history: state.history,
    pages,
    comparisons: await comparisonsFor(id),
    previous: order[index - 1] ?? null,
    next: order[index + 1] ?? null,
    labelEditing
  }
}

export const get = (id: string) =>
  Effect.flatMap(
    Effect.promise(() => detail(id)),
    (d) => (d === null ? Effect.fail(new GroundTruthNotFound({ id })) : Effect.succeed(d))
  )

const requireEditing = Effect.suspend(() =>
  labelEditing
    ? Effect.void
    : Effect.fail(
        new LabelEditingDisabled({
          message: "Ground-truth editing is off. Start the server with LABEL_EDITING=true (development only)."
        })
      )
)

const find = (id: string) =>
  Effect.suspend(() => {
    const state = states.get(id)
    return state === undefined ? Effect.fail(new GroundTruthNotFound({ id })) : Effect.succeed(state)
  })

const record = (state: State, action: "confirm" | "edit", changes: ReadonlyArray<FieldChange>) => {
  const at = new Date().toISOString()
  state.reviewed = true
  state.reviewedAt = at
  state.history.push({ at, action, changes })
}

export const confirm = (id: string) =>
  requireEditing.pipe(
    Effect.andThen(find(id)),
    Effect.tap((state) => Effect.sync(() => record(state, "confirm", []))),
    Effect.andThen(get(id))
  )

const diffClaims = (before: WarrantyClaim | null, after: WarrantyClaim | null): Array<FieldChange> => {
  const paths = new Set([...(before ? fieldPaths(before) : []), ...(after ? fieldPaths(after) : [])])
  const changes: Array<FieldChange> = []
  for (const path of paths) {
    const b = before ? getFieldValue(before, path) : null
    const a = after ? getFieldValue(after, path) : null
    if (b !== a) changes.push({ path: `values.${path}`, before: b, after: a })
  }
  return changes
}

export const save = (id: string, payload: SaveGroundTruth) =>
  requireEditing.pipe(
    Effect.andThen(find(id)),
    Effect.flatMap((state) => {
      const before = state.truth
      const claim = isClaimDocument(payload.documentType)
      if (claim && (payload.values === null || payload.expectedRules === null || payload.expectedDecision === null)) {
        return Effect.fail(
          new InvalidGroundTruth({
            message: "A claim document needs values, expected rule results and an expected decision."
          })
        )
      }
      const values = claim ? payload.values : null
      const expectedRules = claim ? payload.expectedRules : null
      const expectedDecision = claim ? payload.expectedDecision : null
      const changes: Array<FieldChange> = [
        ...(before.documentType !== payload.documentType
          ? [{ path: "documentType", before: before.documentType, after: payload.documentType }]
          : []),
        ...diffClaims(before.values, values),
        ...ruleIds.flatMap((r) => {
          const b = before.expectedRules?.[r] ?? null
          const a = expectedRules?.[r] ?? null
          return b === a ? [] : [{ path: `expectedRules.${r}`, before: b, after: a }]
        }),
        ...(before.expectedDecision !== expectedDecision
          ? [{ path: "expectedDecision", before: before.expectedDecision, after: expectedDecision }]
          : [])
      ]
      return Effect.sync(() => {
        if (changes.length > 0) {
          state.truth = {
            ...before,
            documentType: payload.documentType,
            values: values === null ? null : { ...emptyClaim, ...values },
            expectedRules,
            expectedDecision
          }
        }
        record(state, changes.length > 0 ? "edit" : "confirm", changes)
      })
    }),
    Effect.andThen(get(id))
  )
