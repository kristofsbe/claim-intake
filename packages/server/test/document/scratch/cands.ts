import { readFileSync } from "node:fs"
import { getFieldValue } from "@claim-intake/domain/WarrantyClaim"
import { Effect, Layer } from "effect"
import { Ocr } from "../../../src/document/Ocr.ts"
import { Prepare } from "../../../src/document/Prepare.ts"
import { findCandidates } from "../../../src/document/SourceLocator.ts"

const [id, field] = process.argv.slice(2) as [string, string]
const truth = JSON.parse(readFileSync(`/tmp/ocrexp/docs/${id}.truth.json`, "utf8"))
const program = Effect.gen(function* () {
  const doc = yield* (yield* Prepare).prepare({ path: `/tmp/ocrexp/docs/${truth.file}` }, truth.mediaType, {
    outDir: `/tmp/ocrexp/dbg-${id}`
  })
  const o = yield* (yield* Ocr).recognize(doc)
  const v = getFieldValue(truth.values, field)!
  console.log(field, v, "truth", JSON.stringify(truth.boxes[field]?.box))
  for (const c of findCandidates(o, field, v)) {
    const p = o.pages[c.page - 1]!
    console.log(
      c.score.toFixed(3),
      c.rank.toFixed(3),
      c.page,
      [c.box.x, c.box.y, c.box.width].map((n) => n.toFixed(3)).join(","),
      JSON.stringify(c.words.map((w) => p.words[w]!.text).join(" "))
    )
  }
})
Effect.runPromise(program.pipe(Effect.provide(Layer.mergeAll(Prepare.layer, Ocr.layer)))).catch((e) => {
  console.error(e)
  process.exit(1)
})
