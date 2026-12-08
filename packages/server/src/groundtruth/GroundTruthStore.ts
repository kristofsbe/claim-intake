/**
 * The ground-truth dataset as a reviewable resource: list, detail (with page
 * images and what the evaluated systems produced for comparison), and,
 * with LABEL_EDITING=true only, edits and confirmations written back to the
 * truth JSON files.
 *
 * Files keep the generator's exact formatting (`JSON.stringify(x, null, 2)`
 * plus a newline, key order unchanged). Review state lives in a sidecar per
 * document (`<id>.review.json`: `reviewed_by_human`, `reviewed_at`, edit
 * history); `meta.json`'s `reviewed_by_human` flips to true only when every
 * document is reviewed.
 */

import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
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
  ReviewSidecar,
  type SaveGroundTruth,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Context, Effect, Layer, Schema, Semaphore } from "effect"
import { AppConfig, repoRoot } from "../config/AppConfig.ts"

const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** Writes via a temp file and rename, so a reader never sees half a file. */
const writeAtomic = async (path: string, text: string) => {
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, path)
}

const run = (cmd: string, args: ReadonlyArray<string>) =>
  new Promise<void>((resolve, reject) =>
    execFile(cmd, [...args], { timeout: 60_000 }, (error) => (error ? reject(error) : resolve()))
  )

/** Width and height from a PNG header. */
export const pngSize = (bytes: Uint8Array) => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: v.getUint32(16), height: v.getUint32(20) }
}

const emptySidecar: ReviewSidecar = { reviewed_by_human: false, reviewed_at: null, history: [] }

/** Field-level differences between two claims (scalars and part lines). */
export const diffClaims = (before: WarrantyClaim | null, after: WarrantyClaim | null): Array<FieldChange> => {
  const paths = new Set([...(before ? fieldPaths(before) : []), ...(after ? fieldPaths(after) : [])])
  const changes: Array<FieldChange> = []
  for (const path of paths) {
    const b = before ? getFieldValue(before, path) : null
    const a = after ? getFieldValue(after, path) : null
    if (b !== a) changes.push({ path: `values.${path}`, before: b, after: a })
  }
  return changes
}

/** Rebuilds `next` with the key order of `previous` (new keys appended), so saved files diff cleanly. */
const inKeyOrder = <A extends Record<string, unknown>>(previous: Record<string, unknown> | null, next: A): A => {
  if (previous === null) return next
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(previous)) if (k in next) out[k] = next[k]
  for (const k of Object.keys(next)) if (!(k in out)) out[k] = next[k]
  return out as A
}

interface StrategyDoc {
  readonly id: string
  readonly predictedType?: string
  readonly actualDecision?: string
  readonly error?: string | null
  readonly values?: WarrantyClaim | null
  readonly boxes?: Record<string, LocatedBox | null>
  readonly rules?: ReadonlyArray<{ rule: string; status: string }>
}

export class GroundTruthStore extends Context.Service<
  GroundTruthStore,
  {
    readonly list: Effect.Effect<GroundTruthList>
    get(id: string): Effect.Effect<GroundTruthDetail, GroundTruthNotFound>
    save(
      id: string,
      payload: SaveGroundTruth
    ): Effect.Effect<GroundTruthDetail, GroundTruthNotFound | LabelEditingDisabled | InvalidGroundTruth>
    confirm(id: string): Effect.Effect<GroundTruthDetail, GroundTruthNotFound | LabelEditingDisabled>
    pageImage(id: string, page: number): Effect.Effect<Uint8Array | undefined>
  }
>()("claim-intake/groundtruth/GroundTruthStore") {
  static readonly layer = Layer.effect(
    GroundTruthStore,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const docsDir = join(config.dataDir, "documents")
      const cacheDir = join(repoRoot, "var", "ground-truth-pages")
      const writes = yield* Semaphore.make(1)

      const readJson = (path: string) =>
        Effect.promise(() => readFile(path, "utf8").then((t) => JSON.parse(t) as unknown))

      const meta = readJson(join(docsDir, "meta.json")).pipe(Effect.map(Schema.decodeUnknownSync(DocumentsMeta)))

      const entry = (id: string) =>
        meta.pipe(
          Effect.flatMap((m) => {
            const index = m.documents.findIndex((d) => d.id === id)
            return index < 0
              ? Effect.fail(new GroundTruthNotFound({ id }))
              : Effect.succeed({ meta: m, index, doc: m.documents[index]! })
          })
        )

      const truthOf = (file: string) =>
        readJson(join(docsDir, file)).pipe(Effect.map(Schema.decodeUnknownSync(GroundTruth)))

      const sidecarPath = (id: string) => join(docsDir, `${id}.review.json`)
      const sidecarOf = (id: string) =>
        Effect.promise(() =>
          existsSync(sidecarPath(id))
            ? readFile(sidecarPath(id), "utf8").then((t) => Schema.decodeUnknownSync(ReviewSidecar)(JSON.parse(t)))
            : Promise.resolve(emptySidecar)
        )

      const pagePng = (id: string, file: string, mediaType: string, page: number) =>
        Effect.promise(async () => {
          const out = join(cacheDir, `${id}-${page}.png`)
          if (!existsSync(out)) {
            await mkdir(cacheDir, { recursive: true })
            const source = join(docsDir, file)
            if (mediaType === "application/pdf") {
              const base = join(cacheDir, `${id}-${page}`)
              await run("pdftoppm", [
                "-r",
                "110",
                "-png",
                "-f",
                String(page),
                "-l",
                String(page),
                "-singlefile",
                source,
                base
              ])
            } else {
              await run("magick", [`${source}[0]`, "-strip", `png:${out}`])
            }
          }
          return new Uint8Array(await readFile(out))
        })

      /** What each evaluation produced for this document, newest report format only. */
      const comparisonsFor = (id: string) =>
        Effect.promise(async () => {
          const out: Array<Comparison> = []
          const dir = config.reportsDir
          const details = join(dir, "ocr-boxes.details.json")
          if (existsSync(details)) {
            const d = JSON.parse(await readFile(details, "utf8")) as {
              runAt: string
              documents: Record<
                string,
                { method: string; fields: Record<string, { page: number | null; box: LocatedBox["box"] | null }> }
              >
            }
            const doc = d.documents[id]
            if (doc) {
              out.push({
                source: "ocr",
                label: `OCR + SourceLocator, no model (${doc.method === "pdf_text" ? "PDF text layer" : "tesseract"})`,
                kind: "ocr_boxes",
                synthetic: false,
                runAt: d.runAt,
                values: null,
                boxes: Object.fromEntries(
                  Object.entries(doc.fields).map(([path, f]) => [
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
          }
          for (const [folder, synthetic] of [
            [dir, false],
            [join(dir, "synthetic"), true]
          ] as const) {
            const files = existsSync(folder)
              ? (await readdir(folder)).filter((f) => /^strategy-[A-D]\.json$/.test(f)).sort()
              : []
            for (const f of files) {
              const report = JSON.parse(await readFile(join(folder, f), "utf8")) as {
                strategy: string
                label: string
                runAt: string
                synthetic: boolean
                documentsDetail?: ReadonlyArray<StrategyDoc>
              }
              const doc = report.documentsDetail?.find((x) => x.id === id)
              if (!doc) continue
              out.push({
                source: `${synthetic ? "synthetic-" : ""}strategy-${report.strategy}`,
                label: `Strategy ${report.strategy}: ${report.label}${report.synthetic ? " (synthetic, not a result)" : ""}`,
                kind: "strategy",
                synthetic: report.synthetic,
                runAt: report.runAt,
                values: doc.values ?? null,
                boxes: doc.boxes ?? {},
                predictedType: doc.predictedType ?? null,
                decision: doc.actualDecision ?? null,
                rules: doc.rules ?? null,
                error: doc.error ?? null
              })
            }
          }
          return out
        })

      const list = Effect.gen(function* () {
        const m = yield* meta
        const documents = yield* Effect.forEach(m.documents, (d) =>
          Effect.gen(function* () {
            const t = yield* truthOf(d.truth)
            const s = yield* sidecarOf(d.id)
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
              reviewed: s.reviewed_by_human,
              reviewedAt: s.reviewed_at
            }
          })
        )
        return {
          documents,
          reviewed: documents.filter((d) => d.reviewed).length,
          total: documents.length,
          allReviewed: m.reviewed_by_human,
          labelEditing: config.labelEditing
        } satisfies GroundTruthList
      })

      const get = (id: string) =>
        Effect.gen(function* () {
          const { meta: m, index, doc } = yield* entry(id)
          const truth = yield* truthOf(doc.truth)
          const sidecar = yield* sidecarOf(id)
          const pages = yield* Effect.forEach(
            Array.from({ length: truth.pages }, (_, i) => i + 1),
            (page) =>
              pagePng(id, truth.file, truth.mediaType, page).pipe(Effect.map((png) => ({ page, ...pngSize(png) })))
          )
          return {
            truth,
            reviewed: sidecar.reviewed_by_human,
            reviewedAt: sidecar.reviewed_at,
            history: sidecar.history,
            pages,
            comparisons: yield* comparisonsFor(id),
            previous: m.documents[index - 1]?.id ?? null,
            next: m.documents[index + 1]?.id ?? null,
            labelEditing: config.labelEditing
          } satisfies GroundTruthDetail
        })

      const requireEditing = config.labelEditing
        ? Effect.void
        : Effect.fail(
            new LabelEditingDisabled({
              message: "Ground-truth editing is off. Start the server with LABEL_EDITING=true (development only)."
            })
          )

      /** Marks the document reviewed, appends to its history and keeps meta.json in step. */
      const recordReview = (id: string, entryAction: "confirm" | "edit", changes: ReadonlyArray<FieldChange>) =>
        Effect.gen(function* () {
          const now = new Date().toISOString()
          const sidecar = yield* sidecarOf(id)
          const next: ReviewSidecar = {
            reviewed_by_human: true,
            reviewed_at: now,
            history: [...sidecar.history, { at: now, action: entryAction, changes }]
          }
          yield* Effect.promise(() => writeAtomic(sidecarPath(id), pretty(next)))
          const metaPath = join(docsDir, "meta.json")
          const raw = (yield* readJson(metaPath)) as Record<string, unknown>
          const m = Schema.decodeUnknownSync(DocumentsMeta)(raw)
          const states = yield* Effect.forEach(m.documents, (d) => sidecarOf(d.id))
          const all = states.every((s) => s.reviewed_by_human)
          if (raw.reviewed_by_human !== all) {
            raw.reviewed_by_human = all
            yield* Effect.promise(() => writeAtomic(metaPath, pretty(raw)))
          }
        })

      const confirm = (id: string) =>
        writes.withPermits(1)(
          Effect.gen(function* () {
            yield* requireEditing
            yield* entry(id)
            yield* recordReview(id, "confirm", [])
            return yield* get(id)
          })
        )

      const save = (id: string, payload: SaveGroundTruth) =>
        writes.withPermits(1)(
          Effect.gen(function* () {
            yield* requireEditing
            const { doc } = yield* entry(id)
            const path = join(docsDir, doc.truth)
            const raw = (yield* readJson(path)) as Record<string, unknown>
            const before = Schema.decodeUnknownSync(GroundTruth)(raw)
            const claim = isClaimDocument(payload.documentType)
            if (
              claim &&
              (payload.values === null || payload.expectedRules === null || payload.expectedDecision === null)
            ) {
              return yield* new InvalidGroundTruth({
                message: "A claim document needs values, expected rule results and an expected decision."
              })
            }
            const values = claim ? payload.values : null
            const expectedRules = claim ? payload.expectedRules : null
            const expectedDecision = claim ? payload.expectedDecision : null
            const changes: Array<FieldChange> = [
              ...(before.documentType !== payload.documentType
                ? [{ path: "documentType", before: before.documentType, after: payload.documentType }]
                : []),
              ...diffClaims(before.values, values),
              ...(["R1", "R2", "R3", "R4", "R5", "R6", "R7"] as const).flatMap((r) => {
                const b = before.expectedRules?.[r] ?? null
                const a = expectedRules?.[r] ?? null
                return b === a ? [] : [{ path: `expectedRules.${r}`, before: b, after: a }]
              }),
              ...(before.expectedDecision !== expectedDecision
                ? [{ path: "expectedDecision", before: before.expectedDecision, after: expectedDecision }]
                : [])
            ]
            if (changes.length > 0) {
              raw.documentType = payload.documentType
              raw.values =
                values === null
                  ? null
                  : inKeyOrder((raw.values as Record<string, unknown> | null) ?? { ...emptyClaim }, { ...values })
              raw.expectedRules =
                expectedRules === null
                  ? null
                  : inKeyOrder(raw.expectedRules as Record<string, unknown> | null, { ...expectedRules })
              raw.expectedDecision = expectedDecision
              // Validate before writing: the file must stay a valid GroundTruth.
              yield* Schema.decodeUnknownEffect(GroundTruth)(raw).pipe(
                Effect.mapError((e) => new InvalidGroundTruth({ message: e.message }))
              )
              yield* Effect.promise(() => writeAtomic(path, pretty(raw)))
            }
            yield* recordReview(id, changes.length > 0 ? "edit" : "confirm", changes)
            return yield* get(id)
          })
        )

      const pageImage = (id: string, page: number) =>
        Effect.gen(function* () {
          const found = yield* entry(id).pipe(Effect.option)
          if (found._tag === "None") return undefined
          const truth = yield* truthOf(found.value.doc.truth)
          if (!Number.isInteger(page) || page < 1 || page > truth.pages) return undefined
          return yield* pagePng(id, truth.file, truth.mediaType, page)
        })

      return GroundTruthStore.of({ list, get, save, confirm, pageImage })
    })
  )
}
