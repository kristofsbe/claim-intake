/**
 * Builds OCR documents directly from a text layout (no rendering), for fast
 * SourceLocator tests: each row is one OCR line, words get boxes from a fixed
 * character width.
 */
import type { BBox } from "@claim-intake/domain/WarrantyClaim"
import { unionBox } from "../../../src/document/Geometry.ts"
import { buildPage, type OcrDocument, type RawWord } from "../../../src/document/OcrDocument.ts"

export const CHAR_W = 0.009
export const LINE_H = 0.012

export interface Segment {
  readonly text: string
  /** Left edge (normalised). */
  readonly x: number
  /** Key to get this segment's box back. */
  readonly key?: string
}

export interface Row {
  readonly y: number
  readonly segments: ReadonlyArray<Segment>
}

export interface SyntheticDoc {
  readonly doc: OcrDocument
  readonly boxes: Record<string, BBox>
}

/** Build an OCR document from rows of text; `boxes` holds the box of every keyed segment. */
export const syntheticDoc = (
  pages: ReadonlyArray<ReadonlyArray<Row>>,
  confidence = 0.9,
  method: OcrDocument["method"] = "pdf_text"
): SyntheticDoc => {
  const boxes: Record<string, BBox> = {}
  const ocrPages = pages.map((rows, p) => {
    const raw: Array<RawWord> = []
    rows.forEach((row, r) => {
      for (const seg of row.segments) {
        let x = seg.x
        const segBoxes: Array<BBox> = []
        for (const word of seg.text.split(/\s+/).filter((w) => w !== "")) {
          const box = { x, y: row.y, width: word.length * CHAR_W, height: LINE_H }
          raw.push({ text: word, confidence, box, block: r + 1, paragraph: 1, line: 1 })
          segBoxes.push(box)
          x += (word.length + 1) * CHAR_W
        }
        if (seg.key !== undefined && segBoxes.length > 0) boxes[seg.key] = unionBox(segBoxes)
      }
    })
    return buildPage(p + 1, 1654, 2339, raw)
  })
  return { doc: { method, pages: ocrPages }, boxes }
}

/** Shorthand: one segment per row, rows 0.03 apart. */
export const rows = (lines: ReadonlyArray<ReadonlyArray<Segment>>, top = 0.05): ReadonlyArray<Row> =>
  lines.map((segments, i) => ({ y: top + i * 0.03, segments }))
