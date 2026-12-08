/**
 * Prediction vs ground truth: the generated dataset as a read-only resource
 * for error analysis. Lists the documents, serves their original page images,
 * and for each document what the evaluated systems produced (the key-free
 * OCR + SourceLocator report, and each strategy run) next to the truth.
 */
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  type Comparison,
  DocumentsMeta,
  GroundTruth,
  type GroundTruthDetail,
  type GroundTruthList,
  GroundTruthNotFound,
  type LocatedBox,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { AppConfig, repoRoot } from "../config/AppConfig.ts"

const run = (cmd: string, args: ReadonlyArray<string>) =>
  new Promise<void>((resolve, reject) =>
    execFile(cmd, [...args], { timeout: 60_000 }, (error) => (error ? reject(error) : resolve()))
  )

/** Width and height from a PNG header. */
export const pngSize = (bytes: Uint8Array) => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: v.getUint32(16), height: v.getUint32(20) }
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
    pageImage(id: string, page: number): Effect.Effect<Uint8Array | undefined>
  }
>()("claim-intake/groundtruth/GroundTruthStore") {
  static readonly layer = Layer.effect(
    GroundTruthStore,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const docsDir = join(config.dataDir, "documents")
      const cacheDir = join(repoRoot, "var", "ground-truth-pages")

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
              tags: t.tags
            }
          })
        )
        const sources = new Map<string, { source: string; label: string; synthetic: boolean }>()
        for (const d of documents) {
          for (const c of yield* comparisonsFor(d.id)) {
            if (!sources.has(c.source))
              sources.set(c.source, { source: c.source, label: c.label, synthetic: c.synthetic })
          }
        }
        return {
          documents,
          reviewedByHuman: m.reviewed_by_human,
          sources: [...sources.values()]
        } satisfies GroundTruthList
      })

      const get = (id: string) =>
        Effect.gen(function* () {
          const { meta: m, index, doc } = yield* entry(id)
          const truth = yield* truthOf(doc.truth)
          const pages = yield* Effect.forEach(
            Array.from({ length: truth.pages }, (_, i) => i + 1),
            (page) =>
              pagePng(id, truth.file, truth.mediaType, page).pipe(Effect.map((png) => ({ page, ...pngSize(png) })))
          )
          return {
            truth,
            pages,
            comparisons: yield* comparisonsFor(id),
            previous: m.documents[index - 1]?.id ?? null,
            next: m.documents[index + 1]?.id ?? null
          } satisfies GroundTruthDetail
        })

      const pageImage = (id: string, page: number) =>
        Effect.gen(function* () {
          const found = yield* entry(id).pipe(Effect.option)
          if (found._tag === "None") return undefined
          const truth = yield* truthOf(found.value.doc.truth)
          if (!Number.isInteger(page) || page < 1 || page > truth.pages) return undefined
          return yield* pagePng(id, truth.file, truth.mediaType, page)
        })

      return GroundTruthStore.of({ list, get, pageImage })
    })
  )
}
