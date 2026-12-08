/** Prediction vs ground truth API: read-only dataset with comparisons. */

import { ClaimsApi } from "@claim-intake/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { AppConfig } from "../../src/config/AppConfig.ts"
import { GroundTruthStore } from "../../src/groundtruth/GroundTruthStore.ts"
import { GroundTruthHandlers } from "../../src/http/Handlers.ts"

const App = Layer.mergeAll(
  GroundTruthHandlers.pipe(Layer.provide(GroundTruthStore.layer), Layer.provide(AppConfig.test())),
  HttpServer.layerServices
)

layer(App)("ground-truth API", (it) => {
  it.effect("lists the 40 documents and the available comparison sources", () =>
    Effect.gen(function* () {
      const c = yield* HttpApiTest.groups(ClaimsApi, ["groundTruth"])
      const list = yield* c.groundTruth.list()
      assert.strictEqual(list.documents.length, 40)
      assert.isTrue(list.sources.some((s) => s.source === "ocr" && !s.synthetic))
    })
  )

  it.effect("serves a document with its pages, neighbours and the OCR report's boxes", () =>
    Effect.gen(function* () {
      const c = yield* HttpApiTest.groups(ClaimsApi, ["groundTruth"])
      const d = yield* c.groundTruth.get({ params: { id: "doc-003" } })
      assert.strictEqual(d.truth.id, "doc-003")
      assert.strictEqual(d.previous, "doc-002")
      assert.strictEqual(d.next, "doc-004")
      assert.isAbove(d.pages[0]!.width, 500)
      const ocr = d.comparisons.find((x) => x.source === "ocr")
      assert.isNotNull(ocr?.boxes.serialNumber ?? null)
      const missing = yield* c.groundTruth.get({ params: { id: "doc-999" } }).pipe(Effect.flip)
      assert.strictEqual(missing._tag, "GroundTruthNotFound")
    })
  )
})
