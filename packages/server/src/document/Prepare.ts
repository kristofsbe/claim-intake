/**
 * Page rendering and image preparation for OCR.
 *
 * PDFs are rendered to PNG pages at 200 dpi with `pdftoppm`; images are
 * normalised to greyscale PNG. Pages without a PDF text layer are then
 * prepared for OCR with ImageMagick: quarter-turn orientation from tesseract's
 * orientation detection (`--psm 0`), deskew of small angles, contrast
 * normalisation. Every page records the geometric transform it went through so
 * boxes found on the prepared page can be mapped back to the original page
 * (`mapBoxToOriginal` in `Geometry.ts`).
 */

import { NodeServices } from "@effect/platform-node"
import { Context, Effect, FileSystem, Layer, Path } from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { DocumentIoError, type PrepareError, ToolError, TooManyPages, UnsupportedDocument } from "./Errors.ts"
import { identityTransform, type PageTransform, type QuarterTurn } from "./Geometry.ts"
import { runTool } from "./Tools.ts"

export const supportedMediaTypes = ["application/pdf", "image/png", "image/jpeg"] as const
export type DocumentMediaType = (typeof supportedMediaTypes)[number]

export const isSupportedMediaType = (s: string): s is DocumentMediaType =>
  (supportedMediaTypes as ReadonlyArray<string>).includes(s)

export type PrepareInput = { readonly path: string } | { readonly bytes: Uint8Array }

export interface PrepareOptions {
  /** Directory for the rendered and prepared pages (default: a new temp directory). */
  readonly outDir?: string
  /** Reject documents with more pages (default 5). */
  readonly maxPages?: number
  /** PDF render resolution (default 200). */
  readonly dpi?: number
  /**
   * Contrast step before OCR: `flatten` (default) divides by a blurred copy
   * of the page to remove shadows and uneven lighting, then stretches the
   * levels; `auto-level` only stretches the levels.
   */
  readonly enhance?: Enhance
}

export type Enhance = "flatten" | "auto-level" | "none"

export interface PreparedPage {
  /** 1-based page number. */
  readonly page: number
  /** The page as rendered/decoded, before rotation, deskew and contrast changes. */
  readonly originalPath: string
  /** The prepared page image that OCR runs on. */
  readonly path: string
  readonly width: number
  readonly height: number
  readonly transform: PageTransform
  /** Tesseract orientation confidence, `null` when detection was skipped or failed. */
  readonly orientationConfidence: number | null
}

export interface PreparedDocument {
  readonly mediaType: DocumentMediaType
  readonly sourcePath: string
  readonly workDir: string
  /** True for PDFs with a usable embedded text layer (OCR then reads it instead of the pixels). */
  readonly textLayer: boolean
  readonly pages: ReadonlyArray<PreparedPage>
}

export const MAX_PAGES = 5
export const DEFAULT_DPI = 200

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** Parse `pdfinfo` output; returns the page count or `null`. */
export const parsePdfInfoPages = (out: string): number | null => {
  const m = /^Pages:\s+(\d+)/m.exec(out)
  return m ? Number(m[1]) : null
}

/** Parse tesseract `--psm 0` output into the clockwise rotation that fixes the page. */
export const parseOsd = (out: string): { readonly rotate: QuarterTurn; readonly confidence: number } | null => {
  const rot = /^Rotate:\s*(\d+)/m.exec(out)
  const conf = /^Orientation confidence:\s*([\d.]+)/m.exec(out)
  if (!rot || !conf) return null
  const r = Number(rot[1]) % 360
  if (r !== 0 && r !== 90 && r !== 180 && r !== 270) return null
  return { rotate: r, confidence: Number(conf[1]) }
}

/** Parse the `%[deskew:angle]` ImageMagick prints. */
export const parseDeskewAngle = (out: string): number | null => {
  const n = Number.parseFloat(out.trim())
  return Number.isFinite(n) ? n : null
}

/** Whether `pdftotext` output looks like a real text layer rather than nothing or glyph garbage. */
export const isUsableTextLayer = (text: string, pages: number): boolean => {
  const visible = text.replace(/\s+/g, "")
  if (visible.length < 30 * Math.max(1, pages)) return false
  const alnum = (visible.match(/[\p{L}\p{N}]/gu) ?? []).length
  return alnum / visible.length >= 0.6
}

/** Minimum orientation confidence before a quarter-turn rotation is applied. */
export const MIN_ORIENTATION_CONFIDENCE = 2
/** Deskew angles outside this range (degrees) are ignored as noise or misdetection. */
export const MIN_DESKEW = 0.1
export const MAX_DESKEW = 12

/**
 * Orientations worth trying for a page. A confident OSD result is taken as
 * is; a weak one (photos, noise) is checked against the upright page, and
 * landscape pages (a portrait form photographed sideways) also try both
 * quarter turns.
 */
export const orientationCandidates = (
  osd: { readonly rotate: QuarterTurn; readonly confidence: number } | null,
  width: number,
  height: number
): ReadonlyArray<QuarterTurn> => {
  if (osd && osd.confidence >= MIN_ORIENTATION_CONFIDENCE) return [osd.rotate]
  const out = new Set<QuarterTurn>([0])
  if (osd && osd.confidence >= 0.3) out.add(osd.rotate)
  if (width > height * 1.1) {
    out.add(90)
    out.add(270)
  }
  return [...out]
}

/** Uniform scale that brings the short page side into a range tesseract reads well. */
export const chooseScale = (width: number, height: number): number => {
  const short = Math.min(width, height)
  if (short < 1400) return Math.min(3, 1654 / short)
  if (short > 3600) return 2480 / short
  return 1
}

/** ImageMagick operators for the contrast step on a page of `width`×`height` pixels. */
export const enhanceOps = (enhance: Enhance, width: number, height: number): ReadonlyArray<string> => {
  switch (enhance) {
    case "none":
      return []
    case "auto-level":
      return ["-auto-level"]
    case "flatten":
      // Background estimate: shrink, blur, grow back to the exact page size.
      return [
        "(",
        "+clone",
        "-resize",
        "12.5%",
        "-blur",
        "0x3",
        "-resize",
        `${width}x${height}!`,
        ")",
        "-compose",
        "Divide_Src",
        "-composite",
        "-auto-level"
      ]
  }
}

const extensionFor = (mediaType: DocumentMediaType) =>
  mediaType === "application/pdf" ? "pdf" : mediaType === "image/png" ? "png" : "jpg"

// ---------------------------------------------------------------------------
// Service

export class Prepare extends Context.Service<
  Prepare,
  {
    prepare(
      input: PrepareInput,
      mediaType: string,
      options?: PrepareOptions
    ): Effect.Effect<PreparedDocument, PrepareError>
  }
>()("@claim-intake/server/document/Prepare") {
  /** Live layer; needs `ChildProcessSpawner`, `FileSystem` and `Path` (see `layer`). */
  static readonly layerNoDeps = Layer.effect(
    Prepare,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>()
      const run = (tool: string, args: ReadonlyArray<string>, okExitCodes?: ReadonlyArray<number>) =>
        runTool(tool, args, okExitCodes ? { okExitCodes } : undefined).pipe(Effect.provide(spawner))
      const io = (p: string) => (cause: { readonly message: string }) =>
        new DocumentIoError({ path: p, message: cause.message })

      const imageSize = Effect.fnUntraced(function* (file: string) {
        const out = yield* run("magick", [`${file}[0]`, "-auto-orient", "-format", "%w %h", "info:"])
        const [w, h] = out.stdout.trim().split(/\s+/).map(Number)
        if (!w || !h) {
          return yield* new ToolError({
            tool: "magick",
            args: [file],
            exitCode: 0,
            stderr: out.stderr,
            message: `could not read image size: ${out.stdout}`
          })
        }
        return { width: w, height: h }
      })

      const detectOrientation = (file: string) =>
        run("tesseract", [file, "-", "--psm", "0", "--dpi", "200"]).pipe(
          Effect.map((out) => parseOsd(out.stdout)),
          // Too few characters for orientation detection: keep the page as is.
          Effect.catch(() => Effect.succeed(null))
        )

      /**
       * Skew angle of the page after the quarter turn. Detected on a
       * flattened, binarised copy: photo noise and shadows throw ImageMagick's
       * deskew off on the raw image.
       */
      const detectDeskew = (file: string, rotation: QuarterTurn, width: number, height: number) =>
        run("magick", [
          file,
          "-rotate",
          String(rotation),
          ...enhanceOps("flatten", width, height),
          "-blur",
          "0x1.5",
          "-threshold",
          "70%",
          "-deskew",
          "40%",
          "-format",
          "%[deskew:angle]",
          "info:"
        ]).pipe(Effect.map((out) => parseDeskewAngle(out.stdout) ?? 0))

      /** Count confidently read words (3+ letters, confidence ≥ 70) on the page turned by `rotation`. */
      const orientationScore = Effect.fnUntraced(function* (normPath: string, tmpBase: string, rotation: QuarterTurn) {
        const file = `${tmpBase}-${rotation}.png`
        yield* run("magick", [normPath, "-rotate", String(rotation), "-resize", "60%", "-auto-level", file])
        const out = yield* run("tesseract", [file, "stdout", "-l", "nld+fra+eng", "--psm", "3", "--dpi", "120", "tsv"])
        const rows = out.stdout.split("\n").map((l) => l.split("\t"))
        return rows.filter((r) => r[0] === "5" && Number(r[10]) >= 70 && /\p{L}{3,}/u.test(r[11] ?? "")).length
      })

      /** OCR the page in each candidate orientation and keep the one with the most confidently read words. */
      const pickOrientationByOcr = Effect.fnUntraced(function* (
        normPath: string,
        tmpBase: string,
        candidates: ReadonlyArray<QuarterTurn>
      ) {
        const scores = yield* Effect.forEach(candidates, (r) => orientationScore(normPath, tmpBase, r), {
          concurrency: "unbounded"
        })
        let best = 0
        scores.forEach((s, i) => {
          if (s > scores[best]!) best = i
        })
        return candidates[best]!
      })

      /** Decode one page image, then rotate/deskew/normalise it unless `geometry` is false. */
      const preparePage = Effect.fnUntraced(function* (
        page: number,
        source: string,
        outDir: string,
        geometry: boolean,
        enhance: Enhance
      ) {
        const original = yield* imageSize(source)
        const originalPath = path.join(outDir, `page-${page}-original.png`)
        const normPath = path.join(outDir, `page-${page}-gray.png`)
        const preparedPath = path.join(outDir, `page-${page}.png`)
        const scale = geometry ? chooseScale(original.width, original.height) : 1
        yield* run("magick", [
          `${source}[0]`,
          "-auto-orient",
          "-background",
          "white",
          "-alpha",
          "remove",
          "-alpha",
          "off",
          "+repage",
          originalPath
        ])
        const resize = scale === 1 ? [] : ["-resize", `${(scale * 100).toFixed(3)}%`]
        yield* run("magick", [originalPath, "-colorspace", "Gray", ...resize, "+repage", normPath])
        const norm = yield* imageSize(normPath)

        let rotation: QuarterTurn = 0
        let deskewAngle = 0
        let orientationConfidence: number | null = null
        if (geometry) {
          const osd = yield* detectOrientation(normPath)
          if (osd) orientationConfidence = osd.confidence
          const candidates = orientationCandidates(osd, norm.width, norm.height)
          rotation =
            candidates.length === 1
              ? candidates[0]!
              : yield* pickOrientationByOcr(normPath, path.join(outDir, `page-${page}-orient`), candidates)
          const turned = rotation === 90 || rotation === 270
          const angle = yield* detectDeskew(
            normPath,
            rotation,
            turned ? norm.height : norm.width,
            turned ? norm.width : norm.height
          )
          if (Math.abs(angle) >= MIN_DESKEW && Math.abs(angle) <= MAX_DESKEW) deskewAngle = angle
        }

        const rotateArgs = rotation === 0 ? [] : ["-rotate", String(rotation)]
        const deskewArgs =
          deskewAngle === 0
            ? []
            : ["-background", "white", "-virtual-pixel", "white", "-distort", "SRT", deskewAngle.toFixed(4)]
        const rotatedW = rotation === 90 || rotation === 270 ? norm.height : norm.width
        const rotatedH = rotation === 90 || rotation === 270 ? norm.width : norm.height
        const enhanceArgs = enhanceOps(geometry ? enhance : "auto-level", rotatedW, rotatedH)
        yield* run("magick", [normPath, ...rotateArgs, ...deskewArgs, "+repage", ...enhanceArgs, preparedPath])
        const prepared = yield* imageSize(preparedPath)
        const transform: PageTransform = {
          originalWidth: original.width,
          originalHeight: original.height,
          scale,
          rotation,
          deskewAngle,
          preparedWidth: prepared.width,
          preparedHeight: prepared.height
        }
        if (rotation === 0 && deskewAngle === 0 && (prepared.width !== norm.width || prepared.height !== norm.height)) {
          return yield* new ToolError({
            tool: "magick",
            args: [preparedPath],
            exitCode: 0,
            stderr: "",
            message: "prepared page size changed unexpectedly"
          })
        }
        const result: PreparedPage = {
          page,
          originalPath,
          path: preparedPath,
          width: prepared.width,
          height: prepared.height,
          transform: geometry ? transform : identityTransform(prepared.width, prepared.height),
          orientationConfidence
        }
        return result
      })

      const prepare = Effect.fn("Prepare.prepare")(function* (
        input: PrepareInput,
        mediaType: string,
        options?: PrepareOptions
      ): Effect.fn.Return<PreparedDocument, PrepareError> {
        if (!isSupportedMediaType(mediaType)) {
          return yield* new UnsupportedDocument({ mediaType, message: `unsupported media type ${mediaType}` })
        }
        const maxPages = options?.maxPages ?? MAX_PAGES
        const dpi = options?.dpi ?? DEFAULT_DPI
        const enhance = options?.enhance ?? "flatten"
        const outDir =
          options?.outDir ??
          (yield* fs.makeTempDirectory({ prefix: "claim-intake-prepare-" }).pipe(Effect.mapError(io("tmp"))))
        yield* fs.makeDirectory(outDir, { recursive: true }).pipe(Effect.mapError(io(outDir)))

        let sourcePath: string
        if ("path" in input) {
          sourcePath = input.path
        } else {
          sourcePath = path.join(outDir, `source.${extensionFor(mediaType)}`)
          yield* fs.writeFile(sourcePath, input.bytes).pipe(Effect.mapError(io(sourcePath)))
        }

        const unreadable = (e: ToolError) =>
          new UnsupportedDocument({ mediaType, message: `cannot read document: ${e.stderr || e.message}` })

        if (mediaType === "application/pdf") {
          const info = yield* run("pdfinfo", [sourcePath]).pipe(Effect.mapError(unreadable))
          const pageCount = parsePdfInfoPages(info.stdout)
          if (pageCount === null || pageCount < 1) {
            return yield* new UnsupportedDocument({ mediaType, message: "PDF has no pages" })
          }
          if (pageCount > maxPages) return yield* new TooManyPages({ pages: pageCount, maxPages })
          const text = yield* run("pdftotext", ["-layout", sourcePath, "-"])
          const textLayer = isUsableTextLayer(text.stdout, pageCount)
          const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1)
          const pages = yield* Effect.forEach(
            pageNumbers,
            (page) =>
              Effect.gen(function* () {
                const base = path.join(outDir, `render-${page}`)
                yield* run("pdftoppm", [
                  "-r",
                  String(dpi),
                  "-f",
                  String(page),
                  "-l",
                  String(page),
                  "-png",
                  "-singlefile",
                  sourcePath,
                  base
                ])
                return yield* preparePage(page, `${base}.png`, outDir, !textLayer, enhance)
              }),
            { concurrency: 3 }
          )
          return { mediaType, sourcePath, workDir: outDir, textLayer, pages }
        }

        yield* imageSize(sourcePath).pipe(Effect.mapError(unreadable))
        const page = yield* preparePage(1, sourcePath, outDir, true, enhance)
        return { mediaType, sourcePath, workDir: outDir, textLayer: false, pages: [page] }
      })

      return Prepare.of({ prepare })
    })
  )

  static readonly layer = Prepare.layerNoDeps.pipe(Layer.provide(NodeServices.layer))

  /** A fake that returns a fixed result (or computes one from the input). */
  static readonly layerFake = (
    result: PreparedDocument | ((input: PrepareInput, mediaType: string) => PreparedDocument)
  ) =>
    Layer.succeed(
      Prepare,
      Prepare.of({
        prepare: (input, mediaType) => Effect.succeed(typeof result === "function" ? result(input, mediaType) : result)
      })
    )
}
