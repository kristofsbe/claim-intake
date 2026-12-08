/** The static route serves the built app safely (traversal, bad encodings, API 404s). */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"

const dist = mkdtempSync(join(tmpdir(), "claim-intake-dist-"))
mkdirSync(join(dist, "assets"))
writeFileSync(join(dist, "index.html"), "<!doctype html><title>app</title>")
writeFileSync(join(dist, "assets", "app.JS"), "console.log(1)")
writeFileSync(join(tmpdir(), "secret.txt"), "secret")
process.env.STATIC_DIR = dist

const { StaticRoutes } = await import("../../src/http/Handlers.ts")
const { handler } = HttpRouter.toWebHandler(StaticRoutes.pipe(Layer.provide(HttpServer.layerServices)))
const get = (path: string) => Effect.promise(() => handler(new Request(`http://localhost${path}`)))

describe("static routes", () => {
  it.effect("serves assets with their content type, case-insensitive", () =>
    Effect.gen(function* () {
      const res = yield* get("/assets/app.JS")
      assert.strictEqual(res.status, 200)
      assert.match(res.headers.get("content-type") ?? "", /javascript/)
    })
  )

  it.effect("falls back to index.html for client-side routes", () =>
    Effect.gen(function* () {
      const res = yield* get("/claims/abc")
      assert.strictEqual(res.status, 200)
      assert.include(yield* Effect.promise(() => res.text()), "<title>app</title>")
    })
  )

  it.effect("never serves files outside the dist folder", () =>
    Effect.gen(function* () {
      for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"]) {
        const body = yield* Effect.promise(() =>
          get(p)
            .pipe(Effect.runPromise)
            .then((r) => r.text())
        )
        assert.notInclude(body, "secret", p)
      }
    })
  )

  it.effect("answers a malformed encoding with a 4xx and unknown API paths with 404", () =>
    Effect.gen(function* () {
      // The router itself rejects it before our handler: a 4xx, never a 500.
      const bad = (yield* get("/%E0%A4%A")).status
      assert.isTrue(bad >= 400 && bad < 500, String(bad))
      assert.strictEqual((yield* get("/v1/nope")).status, 404)
    })
  )
})
