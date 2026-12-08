/**
 * Renders test pages with ImageMagick at known positions and reports the
 * exact ink box of each keyed text (normalised), for OCR integration tests.
 */
import { execFileSync } from "node:child_process"
import type { BBox } from "@claim-intake/domain/WarrantyClaim"

export interface PlacedText {
  readonly text: string
  /** Left edge and baseline in pixels. */
  readonly x: number
  readonly y: number
  readonly key?: string
}

export const PAGE_W = 1654
export const PAGE_H = 2339

let fontCache: ReadonlyArray<string> | undefined
/** `-font` arguments for a font that exists on this machine (Liberation/DejaVu), else ImageMagick's default. */
export const fontArgs = (): ReadonlyArray<string> => {
  if (fontCache) return fontCache
  const fonts = execFileSync("magick", ["-list", "font"], { encoding: "utf8" })
  const name = ["Liberation-Sans", "DejaVu-Sans", "Arial"].find((f) => fonts.includes(`Font: ${f}\n`))
  fontCache = name ? ["-font", name] : []
  return fontCache
}

const annotate = (texts: ReadonlyArray<PlacedText>) =>
  texts.flatMap((t) => ["-annotate", `+${Math.round(t.x)}+${Math.round(t.y)}`, t.text.replace(/%/g, "%%")])

const baseArgs = (pointsize: number) => [
  "-size",
  `${PAGE_W}x${PAGE_H}`,
  "xc:white",
  ...fontArgs(),
  "-pointsize",
  String(pointsize),
  "-fill",
  "black"
]

const trimBox = (args: ReadonlyArray<string>) => {
  const info = execFileSync("magick", [...args, "-format", "%@ %w %h", "info:"], { encoding: "utf8" })
  const m = /^(\d+)x(\d+)\+(-?\d+)\+(-?\d+) (\d+) (\d+)/.exec(info.trim())
  if (!m) throw new Error(`unexpected trim box: ${info}`)
  const [w, h, x, y, W, H] = m.slice(1).map(Number) as [number, number, number, number, number, number]
  return { x, y, w, h, W, H }
}

/**
 * Render a page to `out` (any ImageMagick output path). `post` are extra
 * operators applied after drawing (e.g. `-rotate 90`). Returns the
 * normalised ink box of every keyed text on the final image (the generator's
 * ground-truth boxes are ink boxes too).
 */
export const renderPage = (
  out: string,
  texts: ReadonlyArray<PlacedText>,
  options?: { readonly pointsize?: number; readonly post?: ReadonlyArray<string> }
): Record<string, BBox> => {
  const pointsize = options?.pointsize ?? 34
  const post = options?.post ?? []
  execFileSync("magick", [...baseArgs(pointsize), ...annotate(texts), ...post, out])
  const boxes: Record<string, BBox> = {}
  for (const t of texts) {
    if (t.key === undefined) continue
    const b = trimBox([...baseArgs(pointsize), ...annotate([t]), ...post])
    boxes[t.key] = { x: b.x / b.W, y: b.y / b.H, width: b.w / b.W, height: b.h / b.H }
  }
  return boxes
}
