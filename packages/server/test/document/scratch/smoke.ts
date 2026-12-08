import { Effect, Layer } from "effect"
import { Ocr } from "../../../src/document/Ocr.ts"
import { ocrTextWithLineNumbers } from "../../../src/document/OcrDocument.ts"
import { Prepare } from "../../../src/document/Prepare.ts"

const files = process.argv.slice(2)
const program = Effect.gen(function* () {
  const prep = yield* Prepare
  const ocr = yield* Ocr
  for (const f of files) {
    const t0 = Date.now()
    const mt = f.endsWith(".pdf") ? "application/pdf" : f.endsWith(".png") ? "image/png" : "image/jpeg"
    const doc = yield* prep.prepare({ path: f }, mt, { outDir: `/tmp/ocrexp/out-${f.split("/").pop()}` })
    const t1 = Date.now()
    const o = yield* ocr.recognize(doc)
    console.log(
      f,
      JSON.stringify(doc.pages.map((p) => p.transform)),
      doc.textLayer,
      `prep ${t1 - t0}ms ocr ${Date.now() - t1}ms`
    )
    console.log(ocrTextWithLineNumbers(o).slice(0, 600))
  }
})
Effect.runPromise(program.pipe(Effect.provide(Layer.mergeAll(Prepare.layer, Ocr.layer)))).catch((e) => {
  console.error(e)
  process.exit(1)
})
