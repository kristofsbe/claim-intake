import { ClaimsApi } from "@claim-intake/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { AppConfig } from "../src/config/AppConfig.ts"
import { SystemHandlers } from "../src/http/Handlers.ts"

layer(Layer.mergeAll(SystemHandlers.pipe(Layer.provide(AppConfig.test())), HttpServer.layerServices))(
  "system api",
  (it) => {
    it.effect("health reports ok and the LLM mode", () =>
      Effect.gen(function* () {
        const client = yield* HttpApiTest.groups(ClaimsApi, ["system"])
        const health = yield* client.health()
        assert.strictEqual(health.status, "ok")
        assert.strictEqual(health.llmMode, "replay")
        const users = yield* client.users()
        assert.deepStrictEqual(
          users.map((u) => u.id),
          ["hanne", "mathieu", "sofie"]
        )
      })
    )
  }
)
