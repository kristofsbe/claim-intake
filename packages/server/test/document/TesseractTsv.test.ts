import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { buildPage, type OcrDocument, ocrTextWithLineNumbers } from "../../src/document/OcrDocument.ts"
import { parsePdfTextLayout } from "../../src/document/PdfTextLayout.ts"
import { parseTesseractTsv } from "../../src/document/TesseractTsv.ts"

const header = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext"
const row = (...cols: Array<string | number>) => cols.join("\t")

describe("parseTesseractTsv", () => {
  it("parses the real tesseract fixture", () => {
    const tsv = readFileSync(new URL("../fixtures/document/sample.tsv", import.meta.url), "utf8")
    const parsed = parseTesseractTsv(tsv)
    expect(parsed.pageSize).toEqual({ width: 1654, height: 2339 })
    expect(parsed.skipped).toBe(0)
    const texts = parsed.words.map((w) => w.text)
    expect(texts.slice(0, 4)).toEqual(["Garantieaanvraag", "warmtepomp", "Calora", "Services"])
    expect(texts).toContain("NW-2023-004512")
    const first = parsed.words[0]!
    expect(first.box.x).toBeCloseTo(152 / 1654, 6)
    expect(first.box.width).toBeCloseTo(268 / 1654, 6)
    expect(first.confidence).toBeGreaterThan(0.8)
    expect(first.confidence).toBeLessThanOrEqual(1)
  })

  it("skips malformed rows, drops empty words and maps conf -1 to 0", () => {
    const tsv = [
      header,
      row(1, 1, 0, 0, 0, 0, 0, 0, 1000, 2000, -1, ""),
      row(5, 1, 1, 1, 1, 1, 100, 200, 50, 20, 96.5, "Naam:"),
      row(5, 1, 1, 1, 1, 2, 160, 200, 80, 20, -1, "Jan"),
      row(5, 1, 1, 1, 1, 3, 250, 200, 10, 20, 95, "   "),
      row(5, 1, 1, 1, 1, 4, 270, 200, 10, 20, 95, ""),
      "garbage line without tabs",
      row(5, 1, 1, 1, "x", 5, 0, 0, 1, 1, 50, "bad"),
      row(5, 1, 1, 1, 1),
      row(5, 1, 1, 1, 2, 1, 100, 240, 0, 20, 90, "zero-width"),
      row(5, 1, 1, 1, 2, 2, 100, 240, 60, 20, 90, "tab\tinside")
    ].join("\n")
    const parsed = parseTesseractTsv(tsv)
    expect(parsed.skipped).toBe(3)
    expect(parsed.words.map((w) => w.text)).toEqual(["Naam:", "Jan", "tab\tinside"])
    expect(parsed.words[0]!.confidence).toBeCloseTo(0.965, 6)
    expect(parsed.words[1]!.confidence).toBe(0)
    expect(parsed.words[1]!.box).toEqual({ x: 0.16, y: 0.1, width: 0.08, height: 0.01 })
  })

  it("normalises by the given image size over the page row", () => {
    const tsv = [
      header,
      row(1, 1, 0, 0, 0, 0, 0, 0, 10, 10, -1, ""),
      row(5, 1, 1, 1, 1, 1, 50, 50, 50, 50, 90, "x")
    ].join("\n")
    expect(parseTesseractTsv(tsv, { width: 100, height: 200 }).words[0]!.box).toEqual({
      x: 0.5,
      y: 0.25,
      width: 0.5,
      height: 0.25
    })
  })

  it("returns no words without a page size", () => {
    const parsed = parseTesseractTsv([header, row(5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 90, "x")].join("\n"))
    expect(parsed.words).toEqual([])
    expect(parsed.pageSize).toBeNull()
  })

  it("handles empty input and CRLF line endings", () => {
    expect(parseTesseractTsv("").words).toEqual([])
    const tsv = [
      header,
      row(1, 1, 0, 0, 0, 0, 0, 0, 100, 100, -1, ""),
      row(5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 90, "x")
    ].join("\r\n")
    expect(parseTesseractTsv(tsv).words.map((w) => w.text)).toEqual(["x"])
  })
})

describe("buildPage / ocrTextWithLineNumbers", () => {
  const box = { x: 0, y: 0, width: 0.1, height: 0.01 }
  const page = buildPage(1, 100, 100, [
    { text: "Naam:", confidence: 0.9, box, block: 1, paragraph: 1, line: 1 },
    { text: "Jan", confidence: 0.7, box: { ...box, x: 0.2 }, block: 1, paragraph: 1, line: 1 },
    { text: " ", confidence: 0.1, box, block: 1, paragraph: 1, line: 1 },
    { text: "Gent", confidence: 1, box: { ...box, y: 0.1 }, block: 1, paragraph: 1, line: 2 },
    { text: "Totaal", confidence: 1, box: { ...box, y: 0.2 }, block: 2, paragraph: 1, line: 1 }
  ])

  it("groups words into lines with indexes", () => {
    expect(page.lines.map((l) => l.text)).toEqual(["Naam: Jan", "Gent", "Totaal"])
    expect(page.lines[0]!.wordIndexes).toEqual([0, 1])
    expect(page.lines[0]!.confidence).toBeCloseTo(0.8, 6)
    expect(page.lines[0]!.box.width).toBeCloseTo(0.3, 6)
    expect(page.words.map((w) => w.lineIndex)).toEqual([0, 0, 1, 2])
  })

  it("renders numbered lines per page", () => {
    const doc: OcrDocument = { method: "tesseract", pages: [page, { ...page, page: 2 }] }
    expect(ocrTextWithLineNumbers(doc).split("\n")).toEqual([
      "--- page 1 ---",
      "p1 L001: Naam: Jan",
      "p1 L002: Gent",
      "p1 L003: Totaal",
      "--- page 2 ---",
      "p2 L001: Naam: Jan",
      "p2 L002: Gent",
      "p2 L003: Totaal"
    ])
  })
})

describe("parsePdfTextLayout", () => {
  it("parses pages, words and entities", () => {
    const xhtml = `<doc>
  <page width="600.000000" height="800.000000">
    <flow><block xMin="60" yMin="80" xMax="300" yMax="92">
      <line xMin="60" yMin="80" xMax="300" yMax="92">
        <word xMin="60.0" yMin="80.0" xMax="120.0" yMax="92.0">Jan</word>
        <word xMin="130.0" yMin="80.0" xMax="140.0" yMax="92.0">&amp;</word>
        <word xMin="150.0" yMin="80.0" xMax="200.0" yMax="92.0">&#233;t&#xE9;</word>
        <word xMin="bad" yMin="80.0" xMax="200.0" yMax="92.0">skip</word>
      </line>
      <line xMin="60" yMin="100" xMax="300" yMax="112">
        <word xMin="60.0" yMin="100.0" xMax="120.0" yMax="112.0">Gent</word>
      </line>
    </block></flow>
  </page>
  <page width="600" height="800"></page>
</doc>`
    const pages = parsePdfTextLayout(xhtml)
    expect(pages).toHaveLength(2)
    expect(pages[0]!.words.map((w) => w.text)).toEqual(["Jan", "&", "été", "Gent"])
    expect(pages[0]!.words[0]!.box).toEqual({ x: 0.1, y: 0.1, width: 0.1, height: 0.015 })
    expect(pages[0]!.words[3]!.line).toBe(2)
    expect(pages[0]!.words.every((w) => w.confidence === 1)).toBe(true)
    expect(pages[1]!.words).toEqual([])
  })
})
