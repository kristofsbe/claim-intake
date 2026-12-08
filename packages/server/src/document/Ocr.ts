/**
 * OCR of prepared documents.
 *
 * PDFs with a usable text layer are read with `pdftotext -bbox-layout`
 * (confidence 1); everything else goes through tesseract (`-l nld+fra+eng`,
 * TSV output) on the prepared page images. Boxes are normalised, relative
 * to the prepared page image (for text-layer PDFs that page has an identity
 * transform, so they're also original-page boxes), and tight around the ink
 * (text-layer font boxes are shrunk to the dark pixels on the rendered page).
 */
import { NodeServices } from "@effect/platform-node"
import { Context, Effect, FileSystem, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { DocumentIoError, type OcrError, OcrParseError } from "./Errors.ts"
import { type GrayImage, tightenToInk } from "./InkBox.ts"
import { buildPage, type OcrDocument, type OcrPage } from "./OcrDocument.ts"
import { parsePdfTextLayout } from "./PdfTextLayout.ts"
import type { PreparedDocument, PreparedPage } from "./Prepare.ts"
import { parseTesseractTsv } from "./TesseractTsv.ts"
import { runTool } from "./Tools.ts"

export const TESSERACT_LANGS = "nld+fra+eng"

export interface OcrOptions {
  /** Force tesseract even when the PDF has a text layer. */
  readonly forceTesseract?: boolean
  /** Tesseract page segmentation mode (default 3, fully automatic). */
  readonly psm?: number
}

export class Ocr extends Context.Service<
  Ocr,
  {
    /** OCR every page of a prepared document. */
    recognize(doc: PreparedDocument, options?: OcrOptions): Effect.Effect<OcrDocument, OcrError>
    /** OCR a single image with tesseract (boxes normalised by `width`/`height`). */
    recognizeImage(
      page: Pick<PreparedPage, "page" | "path" | "width" | "height">,
      options?: OcrOptions
    ): Effect.Effect<OcrPage, OcrError>
  }
>()("@claim-intake/server/document/Ocr") {
  static readonly layerNoDeps = Layer.effect(
    Ocr,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const fs = yield* FileSystem.FileSystem
      const run = (tool: string, args: ReadonlyArray<string>, env?: Record<string, string>) =>
        runTool(tool, args, env ? { env } : undefined).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
        )

      const recognizeImage = Effect.fn("Ocr.recognizeImage")(function* (
        page: Pick<PreparedPage, "page" | "path" | "width" | "height">,
        options?: OcrOptions
      ) {
        const out = yield* run(
          "tesseract",
          [page.path, "stdout", "-l", TESSERACT_LANGS, "--psm", String(options?.psm ?? 3), "--dpi", "200", "tsv"],
          // Pages run concurrently; keep each tesseract single-threaded.
          { OMP_THREAD_LIMIT: "1" }
        )
        const parsed = parseTesseractTsv(out.stdout, { width: page.width, height: page.height })
        if (parsed.pageSize === null && parsed.words.length === 0 && out.stdout.trim() !== "") {
          return yield* new OcrParseError({ source: "tesseract", message: "no page row in TSV output" })
        }
        return buildPage(page.page, page.width, page.height, parsed.words)
      })

      const readTextLayer = Effect.fnUntraced(function* (doc: PreparedDocument) {
        const out = yield* run("pdftotext", ["-bbox-layout", doc.sourcePath, "-"])
        const pdfPages = parsePdfTextLayout(out.stdout)
        if (pdfPages.length !== doc.pages.length) {
          return yield* new OcrParseError({
            source: "pdftotext",
            message: `expected ${doc.pages.length} pages, parsed ${pdfPages.length}`
          })
        }
        return yield* Effect.forEach(
          doc.pages,
          (p, i) =>
            Effect.gen(function* () {
              const img = yield* readGray(p.path, p.width, p.height)
              return buildPage(p.page, p.width, p.height, tightenToInk(img, pdfPages[i]!.words))
            }),
          { concurrency: 3 }
        )
      })

      /** Decode a page image to raw 8-bit greyscale pixels. */
      const readGray = Effect.fnUntraced(function* (path: string, width: number, height: number) {
        const raw = `${path}.gray`
        yield* run("magick", [path, "-colorspace", "Gray", "-depth", "8", `gray:${raw}`])
        const pixels = yield* fs
          .readFile(raw)
          .pipe(Effect.mapError((e) => new DocumentIoError({ path: raw, message: e.message })))
        yield* fs.remove(raw).pipe(Effect.ignore)
        if (pixels.length !== width * height) {
          return yield* new OcrParseError({
            source: "magick",
            message: `expected ${width * height} grey pixels, got ${pixels.length}`
          })
        }
        const img: GrayImage = { width, height, pixels }
        return img
      })

      const recognize = Effect.fn("Ocr.recognize")(function* (
        doc: PreparedDocument,
        options?: OcrOptions
      ): Effect.fn.Return<OcrDocument, OcrError> {
        if (doc.textLayer && options?.forceTesseract !== true) {
          return { method: "pdf_text", pages: yield* readTextLayer(doc) }
        }
        const pages = yield* Effect.forEach(doc.pages, (p) => recognizeImage(p, options), { concurrency: 4 })
        return { method: "tesseract", pages }
      })

      return Ocr.of({ recognize, recognizeImage })
    })
  )

  static readonly layer = Ocr.layerNoDeps.pipe(Layer.provide(NodeServices.layer))

  /** A fake returning a fixed OCR document (or one computed from the prepared document). */
  static readonly layerFake = (result: OcrDocument | ((doc: PreparedDocument) => OcrDocument)) =>
    Layer.succeed(
      Ocr,
      Ocr.of({
        recognize: (doc) => Effect.succeed(typeof result === "function" ? result(doc) : result),
        recognizeImage: (page) => {
          const doc = typeof result === "function" ? undefined : result
          const found = doc?.pages.find((p) => p.page === page.page)
          return Effect.succeed(found ?? buildPage(page.page, page.width, page.height, []))
        }
      })
    )
}
