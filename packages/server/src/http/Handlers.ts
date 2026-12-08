import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { ClaimsApi, demoUsers, EvalReport } from "@claim-intake/domain"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { ClaimService } from "../claims/ClaimService.ts"
import { Pipeline } from "../claims/Pipeline.ts"
import { AppConfig, repoRoot } from "../config/AppConfig.ts"
import { DemoPlayer } from "../demo/DemoPlayer.ts"

export const SystemHandlers = HttpApiBuilder.group(ClaimsApi, "system", (handlers) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    return handlers
      .handle("health", () =>
        Effect.succeed({ status: "ok" as const, version: "0.1.0", llmMode: config.llmMode, demoMode: config.demoMode })
      )
      .handle("users", () => Effect.succeed(demoUsers))
  })
)

export const ClaimsHandlers = HttpApiBuilder.group(ClaimsApi, "claims", (handlers) =>
  Effect.gen(function* () {
    const claims = yield* ClaimService
    return handlers
      .handle("list", ({ query }) => claims.list(query.state))
      .handle("get", ({ params }) => claims.get(params.id))
      .handle("upload", ({ payload }) =>
        Effect.gen(function* () {
          const file = payload.file
          const bytes = yield* Effect.promise(() => readFile(file.path).then((b) => new Uint8Array(b)))
          return yield* claims.upload({ name: file.name, bytes, contentType: file.contentType })
        })
      )
      .handle("correct", ({ params, payload }) => claims.correct(params.id, payload))
      .handle("revalidate", ({ params }) => claims.revalidate(params.id))
      .handle("decide", ({ params, payload }) => claims.decide(params.id, payload))
  })
)

export const reportsDir = join(repoRoot, "packages", "evals", "reports")

/** Real eval reports only: synthetic runs live in reports/synthetic and are never served. */
export const readReports = Effect.promise(async () => {
  const files = await readdir(reportsDir).catch(() => [] as Array<string>)
  const out: Array<EvalReport> = []
  for (const f of files.filter((f) => f.endsWith(".json")).sort()) {
    try {
      const report = Schema.decodeUnknownSync(EvalReport)(JSON.parse(await readFile(join(reportsDir, f), "utf8")))
      if (!report.synthetic) out.push(report)
    } catch {
      // ignore files that aren't reports
    }
  }
  return out
})

export const EvalsHandlers = HttpApiBuilder.group(ClaimsApi, "evals", (handlers) =>
  Effect.succeed(handlers.handle("list", () => readReports))
)

export const DemoHandlers = HttpApiBuilder.group(ClaimsApi, "demo", (handlers) =>
  Effect.gen(function* () {
    const demo = yield* DemoPlayer
    return handlers.handle("play", () => demo.play)
  })
)

/** Page images, outside the typed API (binary). */
export const PageRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const pipeline = yield* Pipeline
    yield* router.add("GET", "/v1/claims/:id/pages/:file", (_request) =>
      Effect.gen(function* () {
        const params = yield* HttpRouter.params
        const page = Number(/^(\d+)\.png$/.exec(params.file ?? "")?.[1] ?? Number.NaN)
        const path = Number.isInteger(page) ? yield* pipeline.pagePath(params.id ?? "", page) : undefined
        if (!path) return HttpServerResponse.empty({ status: 404 })
        const bytes = yield* Effect.promise(() => readFile(path).then((b) => new Uint8Array(b)))
        return HttpServerResponse.uint8Array(bytes, {
          contentType: "image/png",
          headers: { "cache-control": "private, max-age=3600" }
        })
      })
    )
  })
)

export const AllHandlers = Layer.mergeAll(SystemHandlers, ClaimsHandlers, EvalsHandlers, DemoHandlers)
