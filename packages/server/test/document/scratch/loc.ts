import { emptyClaim } from "@claim-intake/domain/WarrantyClaim"
import { Effect, Layer } from "effect"
import { mapBoxToOriginal } from "../../../src/document/Geometry.ts"
import { Ocr } from "../../../src/document/Ocr.ts"
import { Prepare } from "../../../src/document/Prepare.ts"
import { locateFields } from "../../../src/document/SourceLocator.ts"

const f = process.argv[2]!
const program = Effect.gen(function* () {
  const doc = yield* (yield* Prepare).prepare({ path: f }, "image/png", { outDir: "/tmp/ocrexp/out-loc" })
  const o = yield* (yield* Ocr).recognize(doc)
  const claim = {
    ...emptyClaim,
    submitterName: "Jan Peeters",
    siteAddress: "Kerkstraat 12, 9000 Gent",
    serialNumber: "NW-2023-004512",
    installDate: "2021-03-12",
    failureDate: "2024-11-04",
    totalAmount: 1234.5,
    errorCode: "E04",
    faultDescription: "De warmtepomp geeft foutcode E04 en verwarmt niet meer"
  }
  const t0 = performance.now()
  const r = locateFields(o, claim)
  console.log("ms", performance.now() - t0)
  for (const [k, v] of Object.entries(r))
    if (v) {
      const b = mapBoxToOriginal(doc.pages[0]!.transform, v.box)
      console.log(
        k,
        v.matchScore.toFixed(2),
        [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 1000))
      )
    }
})
Effect.runPromise(program.pipe(Effect.provide(Layer.mergeAll(Prepare.layer, Ocr.layer)))).catch((e) => {
  console.error(e)
  process.exit(1)
})
