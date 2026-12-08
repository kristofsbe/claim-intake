import { readFileSync } from "node:fs"
import { getFieldValue } from "@claim-intake/domain/WarrantyClaim"
import { Effect, Layer } from "effect"
import { iou, mapBoxToOriginal } from "../../../src/document/Geometry.ts"
import { Ocr } from "../../../src/document/Ocr.ts"
import { Prepare } from "../../../src/document/Prepare.ts"
import { locateFields } from "../../../src/document/SourceLocator.ts"

const [id, ...fields] = process.argv.slice(2)
const truth = JSON.parse(readFileSync(`/tmp/ocrexp/docs/${id}.truth.json`, "utf8"))
const r3 = (b: any) => (b ? [b.x, b.y, b.width, b.height].map((n: number) => n.toFixed(3)).join(",") : "-")
const program = Effect.gen(function* () {
  const doc = yield* (yield* Prepare).prepare({ path: `/tmp/ocrexp/docs/${truth.file}` }, truth.mediaType, {
    outDir: `/tmp/ocrexp/dbg-${id}`
  })
  const o = yield* (yield* Ocr).recognize(doc)
  console.log(JSON.stringify(doc.pages.map((p) => p.transform)), o.method)
  const loc = locateFields(o, truth.values)
  for (const f of fields.length ? fields : Object.keys(truth.boxes)) {
    const tb = truth.boxes[f]
    const s = loc[f]
    const page = doc.pages.find((p) => p.page === s?.page)
    const back = s && page ? mapBoxToOriginal(page.transform, s.box) : null
    console.log(
      f,
      JSON.stringify(getFieldValue(truth.values, f)),
      "truth",
      tb?.page,
      r3(tb?.box),
      "found",
      s?.page,
      r3(back),
      s?.matchScore.toFixed(2),
      back && tb ? iou(back, tb.box).toFixed(2) : ""
    )
    if (tb && fields.length) {
      const pg = o.pages[tb.page - 1]!
      const t = mapBoxToOriginal
      for (const w of pg.words) {
        const b = mapBoxToOriginal(doc.pages[tb.page - 1]!.transform, w.box)
        if (Math.abs(b.y - tb.box.y) < 0.03 && b.x > tb.box.x - 0.2 && b.x < tb.box.x + tb.box.width + 0.1)
          console.log("   ", JSON.stringify(w.text), r3(b), w.confidence.toFixed(2))
      }
    }
  }
})
Effect.runPromise(program.pipe(Effect.provide(Layer.mergeAll(Prepare.layer, Ocr.layer)))).catch((e) => {
  console.error(e)
  process.exit(1)
})
