/**
 * Property test with real tesseract: random values rendered at known
 * positions on a clean page are found by OCR + SourceLocator with IoU ≥ 0.5.
 * Few runs (each one renders and OCRs a page); the bulk of the property
 * testing runs on synthetic OCR documents in SourceLocator.test.ts.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { emptyClaim, type WarrantyClaim } from "@claim-intake/domain/WarrantyClaim"
import { afterAll, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import fc from "fast-check"
import { iou } from "../../src/document/Geometry.ts"
import { Ocr } from "../../src/document/Ocr.ts"
import { locateFields } from "../../src/document/SourceLocator.ts"
import { PAGE_H, PAGE_W, type PlacedText, renderPage } from "./helpers/render.ts"

const dir = mkdtempSync(join(tmpdir(), "ocr-prop-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const pick = <T>(xs: ReadonlyArray<T>) => fc.constantFrom(...xs)
const digits = (n: number) => fc.integer({ min: 10 ** (n - 1), max: 10 ** n - 1 }).map(String)

const scenario = fc.record({
  name: fc.tuple(
    pick(["Jan", "Marie", "Pieter", "Sofie", "Luc", "Nathalie"]),
    pick(["Peeters", "Dubois", "Janssens", "Lambert", "Maes"])
  ),
  serial: fc.tuple(pick(["NW", "AR", "HP"]), digits(4), digits(6)),
  install: fc.record({
    y: fc.integer({ min: 2016, max: 2024 }),
    m: fc.integer({ min: 1, max: 12 }),
    d: fc.integer({ min: 10, max: 28 })
  }),
  total: fc.integer({ min: 1000, max: 500000 }),
  invoice: digits(5),
  rowOrder: fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 5, maxLength: 5 }),
  pointsize: fc.integer({ min: 28, max: 40 }),
  valueX: fc.integer({ min: 480, max: 700 })
})

const runOcr = (file: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const page = yield* (yield* Ocr).recognizeImage({ page: 1, path: file, width: PAGE_W, height: PAGE_H })
      return { method: "tesseract" as const, pages: [page] }
    }).pipe(Effect.provide(Ocr.layer))
  )

describe("OCR + SourceLocator property (real tesseract)", () => {
  it("locates rendered values with IoU >= 0.5", { timeout: 60_000 }, async () => {
    let run = 0
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const iso = `${s.install.y}-${String(s.install.m).padStart(2, "0")}-${String(s.install.d).padStart(2, "0")}`
        const printedDate = `${String(s.install.d).padStart(2, "0")}/${String(s.install.m).padStart(2, "0")}/${s.install.y}`
        const total = s.total / 100
        const [int, frac] = total.toFixed(2).split(".") as [string, string]
        const claim: WarrantyClaim = {
          ...emptyClaim,
          submitterName: `${s.name[0]} ${s.name[1]}`,
          serialNumber: `${s.serial[0]}-${s.serial[1]}-${s.serial[2]}`,
          installDate: iso,
          totalAmount: total,
          invoiceNumber: `F${s.invoice}`
        }
        const fields: ReadonlyArray<readonly [string, string, string]> = [
          ["Naam:", claim.submitterName!, "submitterName"],
          ["Serienummer:", claim.serialNumber!, "serialNumber"],
          ["Installatiedatum:", printedDate, "installDate"],
          ["Totaal (EUR):", `${int.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${frac}`, "totalAmount"],
          ["Factuurnummer:", claim.invoiceNumber!, "invoiceNumber"]
        ]
        const texts: Array<PlacedText> = [{ text: "Calora Services - garantieaanvraag", x: 150, y: 180 }]
        s.rowOrder.forEach((fi, row) => {
          const [label, value, key] = fields[fi]!
          const y = 300 + row * 90
          texts.push({ text: label, x: 150, y }, { text: value, x: s.valueX, y, key })
        })
        const file = join(dir, `page-${run++}.png`)
        const truth = renderPage(file, texts, { pointsize: s.pointsize })
        const located = locateFields(await runOcr(file), claim)
        for (const [, , key] of fields) {
          expect(located[key], key).not.toBeNull()
          expect(iou(located[key]!.box, truth[key]!), key).toBeGreaterThanOrEqual(0.5)
        }
      }),
      { numRuns: 4 }
    )
  })
})
