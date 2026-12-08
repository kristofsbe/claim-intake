/**
 * Pure parser for tesseract's TSV output (`tesseract img stdout tsv`).
 *
 * Columns: level, page_num, block_num, par_num, line_num, word_num, left,
 * top, width, height, conf, text. Level 5 rows are words; `conf` is 0..100,
 * or -1 for non-word rows.
 */
import type { RawWord } from "./OcrDocument.ts"

export interface TsvParseResult {
  readonly words: ReadonlyArray<RawWord>
  /** Page size from the level-1 row, if present. */
  readonly pageSize: { readonly width: number; readonly height: number } | null
  /** Number of non-empty data lines that couldn't be parsed. */
  readonly skipped: number
}

const HEADER = "level"
const NUMERIC = /^-?\d+(\.\d+)?$/

/**
 * Parse tesseract TSV. Boxes are normalised by `size` (the image size) when
 * given, else by the level-1 page row. Malformed rows are skipped and counted;
 * words with empty text are dropped; a confidence of -1 on a word becomes 0.
 */
export const parseTesseractTsv = (
  tsv: string,
  size?: { readonly width: number; readonly height: number }
): TsvParseResult => {
  type Row = {
    level: number
    block: number
    par: number
    line: number
    left: number
    top: number
    width: number
    height: number
    conf: number
    text: string
  }
  const rows: Array<Row> = []
  let skipped = 0
  for (const rawLine of tsv.split(/\r?\n/)) {
    if (rawLine.trim() === "") continue
    const cols = rawLine.split("\t")
    if (cols[0] === HEADER) continue
    if (cols.length < 11) {
      skipped++
      continue
    }
    const head = cols.slice(0, 11)
    if (!head.every((c) => NUMERIC.test(c.trim()))) {
      skipped++
      continue
    }
    const [level, , block, par, line, , left, top, width, height, conf] = head.map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number
    ]
    rows.push({ level, block, par, line, left, top, width, height, conf, text: cols.slice(11).join("\t") })
  }
  const pageRow = rows.find((r) => r.level === 1)
  const pageSize =
    pageRow && pageRow.width > 0 && pageRow.height > 0 ? { width: pageRow.width, height: pageRow.height } : null
  const norm = size ?? pageSize
  if (!norm) return { words: [], pageSize, skipped }

  const words: Array<RawWord> = []
  for (const r of rows) {
    if (r.level !== 5) continue
    const text = r.text.trim()
    if (text === "" || r.width <= 0 || r.height <= 0) continue
    words.push({
      text,
      confidence: r.conf < 0 ? 0 : Math.min(1, r.conf / 100),
      box: {
        x: r.left / norm.width,
        y: r.top / norm.height,
        width: r.width / norm.width,
        height: r.height / norm.height
      },
      block: r.block,
      paragraph: r.par,
      line: r.line
    })
  }
  return { words, pageSize, skipped }
}
