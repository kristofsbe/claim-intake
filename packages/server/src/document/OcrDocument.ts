/**
 * The OCR result model: words with normalised boxes (relative to the prepared
 * page image), grouped into lines in reading order.
 */
import type { BBox } from "@claim-intake/domain/WarrantyClaim"
import { unionBox } from "./Geometry.ts"

export type OcrMethod = "tesseract" | "pdf_text"

export interface OcrWord {
  readonly text: string
  /** 0..1 (1 for PDF text layers). */
  readonly confidence: number
  /** Normalised box on the prepared page. */
  readonly box: BBox
  readonly block: number
  readonly paragraph: number
  readonly line: number
  /** Index into `OcrPage.lines`. */
  readonly lineIndex: number
}

export interface OcrLine {
  readonly text: string
  readonly box: BBox
  /** Mean word confidence. */
  readonly confidence: number
  readonly block: number
  readonly paragraph: number
  readonly line: number
  /** Indexes into `OcrPage.words`, in reading order. */
  readonly wordIndexes: ReadonlyArray<number>
}

export interface OcrPage {
  /** 1-based page number. */
  readonly page: number
  /** Pixel size of the page image the boxes are relative to. */
  readonly width: number
  readonly height: number
  readonly words: ReadonlyArray<OcrWord>
  readonly lines: ReadonlyArray<OcrLine>
}

export interface OcrDocument {
  readonly method: OcrMethod
  readonly pages: ReadonlyArray<OcrPage>
}

export interface RawWord {
  readonly text: string
  readonly confidence: number
  readonly box: BBox
  readonly block: number
  readonly paragraph: number
  readonly line: number
}

/**
 * Group words (in reading order) into lines: consecutive words with the same
 * block/paragraph/line ids form one line.
 */
export const buildPage = (page: number, width: number, height: number, raw: ReadonlyArray<RawWord>): OcrPage => {
  const words: Array<OcrWord> = []
  const lines: Array<OcrLine> = []
  let current: Array<number> = []
  const flush = () => {
    if (current.length === 0) return
    const ws = current.map((i) => words[i]!)
    const first = ws[0]!
    lines.push({
      text: ws.map((w) => w.text).join(" "),
      box: unionBox(ws.map((w) => w.box)),
      confidence: ws.reduce((s, w) => s + w.confidence, 0) / ws.length,
      block: first.block,
      paragraph: first.paragraph,
      line: first.line,
      wordIndexes: current
    })
    current = []
  }
  for (const w of raw) {
    const text = w.text.trim()
    if (text === "") continue
    const prev = current.length > 0 ? words[current[current.length - 1]!] : undefined
    if (prev && (prev.block !== w.block || prev.paragraph !== w.paragraph || prev.line !== w.line)) flush()
    current.push(words.length)
    words.push({ ...w, text, lineIndex: lines.length })
  }
  flush()
  return { page, width, height, words, lines }
}

/** Plain text of the document, one OCR line per text line, pages separated by a blank line. */
export const ocrPlainText = (doc: OcrDocument): string =>
  doc.pages.map((p) => p.lines.map((l) => l.text).join("\n")).join("\n\n")

/**
 * Render the OCR text with page and line numbers for a text-only LLM prompt:
 *
 * ```
 * --- page 1 ---
 * p1 L001: Garantieaanvraag warmtepomp
 * p1 L002: Naam: Jan Peeters
 * ```
 */
export const ocrTextWithLineNumbers = (doc: OcrDocument): string =>
  doc.pages
    .map((p) =>
      [
        `--- page ${p.page} ---`,
        ...p.lines.map((l, i) => `p${p.page} L${String(i + 1).padStart(3, "0")}: ${l.text}`)
      ].join("\n")
    )
    .join("\n")

/** Mean word confidence over the document (0 when there are no words). */
export const meanConfidence = (doc: OcrDocument): number => {
  const words = doc.pages.flatMap((p) => p.words)
  return words.length === 0 ? 0 : words.reduce((s, w) => s + w.confidence, 0) / words.length
}
