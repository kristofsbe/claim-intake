/**
 * Pure parser for `pdftotext -bbox-layout` output: pages with words and their
 * boxes in PDF points, normalised by the page size.
 */
import type { RawWord } from "./OcrDocument.ts"

export interface PdfTextPage {
  /** Page size in points. */
  readonly width: number
  readonly height: number
  readonly words: ReadonlyArray<RawWord>
}

const attr = (tag: string, name: string): number => {
  const m = new RegExp(`${name}="([-\\d.eE+]+)"`).exec(tag)
  return m ? Number(m[1]) : Number.NaN
}

const decodeEntities = (s: string) =>
  s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")

/** Parse the XHTML `pdftotext -bbox-layout` writes. Unparseable words are skipped. */
export const parsePdfTextLayout = (xhtml: string): ReadonlyArray<PdfTextPage> => {
  const pages: Array<PdfTextPage> = []
  const pageRe = /<page\b([^>]*)>([\s\S]*?)<\/page>/g
  for (const pm of xhtml.matchAll(pageRe)) {
    const width = attr(pm[1]!, "width")
    const height = attr(pm[1]!, "height")
    if (!(width > 0 && height > 0)) continue
    const body = pm[2]!
    const words: Array<RawWord> = []
    let block = 0
    for (const bm of body.matchAll(/<block\b[^>]*>([\s\S]*?)<\/block>/g)) {
      block++
      let line = 0
      for (const lm of bm[1]!.matchAll(/<line\b[^>]*>([\s\S]*?)<\/line>/g)) {
        line++
        for (const wm of lm[1]!.matchAll(/<word\b([^>]*)>([\s\S]*?)<\/word>/g)) {
          const tag = wm[1]!
          const xMin = attr(tag, "xMin")
          const yMin = attr(tag, "yMin")
          const xMax = attr(tag, "xMax")
          const yMax = attr(tag, "yMax")
          const text = decodeEntities(wm[2]!).trim()
          if (text === "" || ![xMin, yMin, xMax, yMax].every(Number.isFinite)) continue
          words.push({
            text,
            confidence: 1,
            box: {
              x: xMin / width,
              y: yMin / height,
              width: (xMax - xMin) / width,
              height: (yMax - yMin) / height
            },
            block,
            paragraph: 1,
            line
          })
        }
      }
    }
    pages.push({ width, height, words })
  }
  return pages
}
