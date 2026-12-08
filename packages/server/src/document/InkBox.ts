/**
 * Tightens word boxes to the glyph ink on the rendered page.
 *
 * A PDF text layer reports font bounding boxes (ascent to descent), which are
 * much taller than the letters, especially for display or handwriting fonts;
 * tesseract reports ink boxes. Shrinking text-layer boxes to the dark pixels
 * inside them makes both OCR sources report the same kind of box.
 */
import type { BBox } from "@claim-intake/domain/WarrantyClaim"
import type { RawWord } from "./OcrDocument.ts"

/** An 8-bit greyscale image, row-major, one byte per pixel. */
export interface GrayImage {
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
}

/** Pixels darker than this count as ink. */
export const INK_THRESHOLD = 160

/**
 * The bounding box of the ink inside `box` (normalised), or `box` itself when
 * the region has no ink.
 */
export const inkBox = (img: GrayImage, box: BBox, threshold = INK_THRESHOLD): BBox => {
  const x0 = Math.max(0, Math.floor(box.x * img.width) - 1)
  const y0 = Math.max(0, Math.floor(box.y * img.height) - 1)
  const x1 = Math.min(img.width - 1, Math.ceil((box.x + box.width) * img.width) + 1)
  const y1 = Math.min(img.height - 1, Math.ceil((box.y + box.height) * img.height) + 1)
  // Ink per row, then the densest band of rows (gaps up to 3 px, for accents
  // and dots): font boxes of neighbouring lines can overlap, and their ink
  // must not stretch this word's box.
  const rowInk: Array<number> = []
  for (let y = y0; y <= y1; y++) {
    const row = y * img.width
    let n = 0
    for (let x = x0; x <= x1; x++) if (img.pixels[row + x]! < threshold) n++
    rowInk.push(n)
  }
  let best: { from: number; to: number; ink: number } | null = null
  let from = -1
  let to = -1
  let ink = 0
  let gap = 0
  const close = () => {
    if (from >= 0 && (best === null || ink > best.ink)) best = { from, to, ink }
    from = -1
    ink = 0
    gap = 0
  }
  rowInk.forEach((n, i) => {
    if (n > 0) {
      if (from < 0) from = i
      to = i
      ink += n
      gap = 0
    } else if (from >= 0 && ++gap > 3) {
      close()
    }
  })
  close()
  if (best === null) return box
  const band: { from: number; to: number } = best
  let minX = Number.POSITIVE_INFINITY
  let maxX = -1
  for (let y = y0 + band.from; y <= y0 + band.to; y++) {
    const row = y * img.width
    for (let x = x0; x <= x1; x++) {
      if (img.pixels[row + x]! < threshold) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
      }
    }
  }
  return {
    x: minX / img.width,
    y: (y0 + band.from) / img.height,
    width: (maxX + 1 - minX) / img.width,
    height: (band.to + 1 - band.from) / img.height
  }
}

/** Tighten every word box to its ink. */
/** Share of pixels inside a box that are ink. */
export const inkCoverage = (img: GrayImage, box: BBox, threshold = INK_THRESHOLD): number => {
  const x0 = Math.max(0, Math.floor(box.x * img.width))
  const y0 = Math.max(0, Math.floor(box.y * img.height))
  const x1 = Math.min(img.width - 1, Math.ceil((box.x + box.width) * img.width))
  const y1 = Math.min(img.height - 1, Math.ceil((box.y + box.height) * img.height))
  let ink = 0
  let total = 0
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      total++
      if (img.pixels[y * img.width + x]! < threshold) ink++
    }
  }
  return total === 0 ? 0 : ink / total
}

/**
 * Tightens text-layer word boxes to the printed letters. A word with no ink
 * under it (white or hidden text, or a bad OCR layer from a scanner) is not
 * what a reviewer sees on the page, so its confidence drops to 0.2: it can
 * still be located, but never counts as confident evidence.
 */
export const tightenToInk = (img: GrayImage, words: ReadonlyArray<RawWord>): ReadonlyArray<RawWord> =>
  words.map((w) => {
    const visible = inkCoverage(img, w.box) > 0.005
    return { ...w, box: inkBox(img, w.box), confidence: visible ? w.confidence : Math.min(w.confidence, 0.2) }
  })
