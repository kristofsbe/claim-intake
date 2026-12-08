import { ClaimsApi } from "@claim-intake/domain/Api"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { SystemHandlers } from "../src/http/SystemHandlers.ts"

layer(Layer.mergeAll(SystemHandlers, HttpServer.layerServices))("system api", (it) => {
  it.effect("health reports ok", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(ClaimsApi, ["system"])
      const health = yield* client.health()
      assert.strictEqual(health.status, "ok")
    })
  )
})
