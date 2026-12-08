import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { emptyClaim } from "@claim-intake/domain/WarrantyClaim"
import { afterAll, assert, expect, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { iou, mapBoxToOriginal } from "../../src/document/Geometry.ts"
import { Ocr } from "../../src/document/Ocr.ts"
import { ocrTextWithLineNumbers } from "../../src/document/OcrDocument.ts"
import {
  enhanceOps,
  isUsableTextLayer,
  orientationCandidates,
  Prepare,
  parseDeskewAngle,
  parseOsd,
  parsePdfInfoPages
} from "../../src/document/Prepare.ts"
import { locateFields } from "../../src/document/SourceLocator.ts"
import { minimalPdf } from "./helpers/minimalPdf.ts"
import { type PlacedText, renderPage } from "./helpers/render.ts"

const dir = mkdtempSync(join(tmpdir(), "prepare-test-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const formTexts: ReadonlyArray<PlacedText> = [
  { text: "Calora Services - Garantieaanvraag warmtepomp", x: 150, y: 200 },
  { text: "Naam:", x: 150, y: 320 },
  { text: "Sofie Janssens", x: 520, y: 320, key: "submitterName" },
  { text: "Serienummer:", x: 150, y: 400 },
  { text: "AR-2022-118734", x: 520, y: 400, key: "serialNumber" },
  { text: "Installatiedatum:", x: 150, y: 480 },
  { text: "14/06/2022", x: 520, y: 480, key: "installDate" },
  { text: "Datum defect:", x: 150, y: 560 },
  { text: "03-01-2025", x: 520, y: 560, key: "failureDate" },
  { text: "Omschrijving: de buitenunit maakt veel lawaai en het toestel", x: 150, y: 680 },
  { text: "valt elke ochtend in storing met code E21.", x: 150, y: 740 }
]
const formClaim = {
  ...emptyClaim,
  submitterName: "Sofie Janssens",
  serialNumber: "AR-2022-118734",
  installDate: "2022-06-14",
  failureDate: "2025-01-03"
}

layer(Layer.mergeAll(Prepare.layer, Ocr.layer))("Prepare + Ocr (real tools)", (it) => {
  it("parses tool output", () => {
    expect(parsePdfInfoPages("Title: x\nPages:          3\nEncrypted: no")).toBe(3)
    expect(parsePdfInfoPages("garbage")).toBeNull()
    expect(
      parseOsd("Page number: 0\nOrientation in degrees: 90\nRotate: 270\nOrientation confidence: 15.17\n")
    ).toEqual({
      rotate: 270,
      confidence: 15.17
    })
    expect(parseOsd("Too few characters. Skipping this page")).toBeNull()
    expect(parseDeskewAngle("-2.99\n")).toBeCloseTo(-2.99, 6)
    expect(parseDeskewAngle("")).toBeNull()
    expect(isUsableTextLayer("", 1)).toBe(false)
    expect(isUsableTextLayer("\f\f", 2)).toBe(false)
    expect(isUsableTextLayer("Naam: Jan Peeters, Kerkstraat 12, 9000 Gent, serienummer NW-2023", 1)).toBe(true)
    // Weak orientation guesses are checked by OCR; landscape pages also try both quarter turns.
    expect(orientationCandidates({ rotate: 90, confidence: 9 }, 1000, 1400)).toEqual([90])
    expect(orientationCandidates({ rotate: 90, confidence: 1.2 }, 1000, 1400)).toEqual([0, 90])
    expect(orientationCandidates(null, 1400, 1000)).toEqual([0, 90, 270])
    expect(enhanceOps("flatten", 100, 200)).toContain("100x200!")
    expect(enhanceOps("none", 1, 1)).toEqual([])
  })

  it.effect("fixes a page scanned upside down and sideways, and maps boxes back", () =>
    Effect.gen(function* () {
      const prepare = yield* Prepare
      const ocr = yield* Ocr
      for (const [rotate, expected] of [
        [90, 270],
        [180, 180]
      ] as const) {
        const file = join(dir, `rot${rotate}.png`)
        const truth = renderPage(file, formTexts, { post: ["-rotate", String(rotate)] })
        const doc = yield* prepare.prepare({ path: file }, "image/png", { outDir: join(dir, `rot${rotate}`) })
        const page = doc.pages[0]!
        assert.strictEqual(page.transform.rotation, expected)
        assert.strictEqual(doc.textLayer, false)
        const result = yield* ocr.recognize(doc)
        assert.strictEqual(result.method, "tesseract")
        expect(ocrTextWithLineNumbers(result)).toContain("Sofie Janssens")
        const located = locateFields(result, formClaim)
        for (const key of ["submitterName", "serialNumber", "installDate", "failureDate"]) {
          const src = located[key]
          assert.isNotNull(src, key)
          const back = mapBoxToOriginal(page.transform, src!.box)
          expect(iou(back, truth[key]!), key).toBeGreaterThan(0.5)
        }
      }
    })
  )

  it.effect("deskews a slightly rotated JPEG", () =>
    Effect.gen(function* () {
      const file = join(dir, "skew.jpg")
      const truth = renderPage(file, formTexts, { post: ["-background", "white", "-rotate", "2.5", "-quality", "85"] })
      const bytes = new Uint8Array(readFileSync(file))
      const doc = yield* (yield* Prepare).prepare({ bytes }, "image/jpeg", { outDir: join(dir, "skew") })
      const page = doc.pages[0]!
      expect(page.transform.rotation).toBe(0)
      expect(page.transform.deskewAngle).toBeCloseTo(-2.5, 0)
      const result = yield* (yield* Ocr).recognize(doc)
      const located = locateFields(result, formClaim)
      for (const key of ["submitterName", "serialNumber", "installDate"]) {
        const back = mapBoxToOriginal(page.transform, located[key]!.box)
        expect(iou(back, truth[key]!), key).toBeGreaterThan(0.5)
      }
    })
  )

  it.effect("reads the text layer of a PDF instead of running OCR", () =>
    Effect.gen(function* () {
      const pdf = minimalPdf([
        {
          texts: [
            { x: 72, y: 100, size: 12, text: "Garantieaanvraag Calora Services" },
            { x: 72, y: 140, size: 11, text: "Serienummer: NW-2023-004512" },
            { x: 72, y: 160, size: 11, text: "Totaal: € 1.234,50" }
          ]
        },
        { texts: [{ x: 72, y: 100, size: 11, text: "Pagina 2: handtekening en datum 12 maart 2024" }] }
      ])
      const doc = yield* (yield* Prepare).prepare({ bytes: pdf }, "application/pdf", { outDir: join(dir, "pdf") })
      assert.strictEqual(doc.textLayer, true)
      assert.strictEqual(doc.pages.length, 2)
      const page = doc.pages[0]!
      // 200 dpi A4
      expect(page.width).toBeGreaterThan(1600)
      expect(page.transform.rotation).toBe(0)
      expect(page.transform.deskewAngle).toBe(0)
      const result = yield* (yield* Ocr).recognize(doc)
      assert.strictEqual(result.method, "pdf_text")
      expect(result.pages[1]!.lines[0]!.text).toBe("Pagina 2: handtekening en datum 12 maart 2024")
      const located = locateFields(result, {
        ...emptyClaim,
        serialNumber: "NW-2023-004512",
        totalAmount: 1234.5,
        failureDate: "2024-03-12"
      })
      const serial = located.serialNumber!
      expect(serial.page).toBe(1)
      expect(serial.ocrConfidence).toBe(1)
      // "Serienummer: " is 13 Helvetica characters at 11pt from x=72pt.
      expect(serial.box.x).toBeGreaterThan(130 / 595)
      expect(serial.box.y).toBeCloseTo((140 - 9) / 842, 1)
      expect(located.totalAmount).not.toBeNull()
      expect(located.failureDate?.page).toBe(2)
    })
  )

  it.effect("rejects documents with more than 5 pages, unknown types and unreadable files", () =>
    Effect.gen(function* () {
      const prepare = yield* Prepare
      const six = minimalPdf(
        Array.from({ length: 6 }, (_, i) => ({ texts: [{ x: 72, y: 100, size: 12, text: `Pagina ${i + 1}` }] }))
      )
      const tooMany = yield* Effect.flip(
        prepare.prepare({ bytes: six }, "application/pdf", { outDir: join(dir, "six") })
      )
      assert.strictEqual(tooMany._tag, "TooManyPages")
      const tiff = yield* Effect.flip(prepare.prepare({ bytes: new Uint8Array([1, 2, 3]) }, "image/tiff"))
      assert.strictEqual(tiff._tag, "UnsupportedDocument")
      const junkPng = yield* Effect.flip(
        prepare.prepare({ bytes: new Uint8Array([1, 2, 3, 4]) }, "image/png", { outDir: join(dir, "junk") })
      )
      assert.strictEqual(junkPng._tag, "UnsupportedDocument")
      writeFileSync(join(dir, "junk.pdf"), "not a pdf")
      const junkPdf = yield* Effect.flip(
        prepare.prepare({ path: join(dir, "junk.pdf") }, "application/pdf", { outDir: join(dir, "junkpdf") })
      )
      assert.strictEqual(junkPdf._tag, "UnsupportedDocument")
    })
  )
})
