import { readdir, readFile } from "node:fs/promises"
import { join, resolve, sep } from "node:path"
import { ClaimsApi, demoUsers, EvalReport } from "@claim-intake/domain"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { ClaimService } from "../claims/ClaimService.ts"
import { Pipeline } from "../claims/Pipeline.ts"
import { AppConfig, repoRoot } from "../config/AppConfig.ts"
import { DemoPlayer } from "../demo/DemoPlayer.ts"
import { GroundTruthStore } from "../groundtruth/GroundTruthStore.ts"

export const SystemHandlers = HttpApiBuilder.group(ClaimsApi, "system", (handlers) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    return handlers
      .handle("health", () =>
        Effect.succeed({
          status: "ok" as const,
          version: "0.1.0",
          llmMode: config.llmMode,
          demoMode: config.demoMode,
          labelEditing: config.labelEditing
        })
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
      .handle("revalidate", ({ params, payload }) => claims.revalidate(params.id, payload.actor))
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
        const bytes = yield* Effect.promise(() =>
          readFile(path).then(
            (b) => new Uint8Array(b),
            () => null
          )
        )
        if (bytes === null) return HttpServerResponse.empty({ status: 404 })
        return HttpServerResponse.uint8Array(bytes, {
          contentType: "image/png",
          headers: { "cache-control": "private, max-age=3600" }
        })
      })
    )
  })
)

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json"
}

/**
 * Serves the built web app (packages/web/dist) when it exists, so one
 * container runs the whole demo. Unknown paths get index.html (client-side
 * routing). In development Vite serves the app instead.
 */
export const StaticRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const dist = resolve(process.env.STATIC_DIR ?? join(repoRoot, "packages", "web", "dist"))
    const index = yield* Effect.promise(() => readFile(join(dist, "index.html")).catch(() => null))
    if (index === null) return
    yield* router.add("GET", "/*", (request) =>
      Effect.gen(function* () {
        let path: string
        try {
          path = decodeURIComponent(new URL(request.url, "http://x").pathname)
        } catch {
          return HttpServerResponse.empty({ status: 400 })
        }
        // Unknown API paths are a 404, not the app shell.
        if (path.startsWith("/v1/") || path === "/v1") return HttpServerResponse.empty({ status: 404 })
        const safe = resolve(dist, `.${path}`)
        const ext = (/\.[a-z0-9]+$/i.exec(safe)?.[0] ?? "").toLowerCase()
        const inside = safe.startsWith(dist + sep)
        const file = ext !== "" && inside ? yield* Effect.promise(() => readFile(safe).catch(() => null)) : null
        if (file !== null) {
          return HttpServerResponse.uint8Array(new Uint8Array(file), {
            contentType: contentTypes[ext] ?? "application/octet-stream",
            headers: path.startsWith("/assets/") ? { "cache-control": "public, max-age=31536000, immutable" } : {}
          })
        }
        return HttpServerResponse.uint8Array(new Uint8Array(index), { contentType: contentTypes[".html"]! })
      })
    )
  })
)

export const GroundTruthHandlers = HttpApiBuilder.group(ClaimsApi, "groundTruth", (handlers) =>
  Effect.gen(function* () {
    const store = yield* GroundTruthStore
    return handlers
      .handle("list", () => store.list)
      .handle("get", ({ params }) => store.get(params.id))
      .handle("save", ({ params, payload }) => store.save(params.id, payload))
      .handle("confirm", ({ params }) => store.confirm(params.id))
  })
)

/** Original page images of dataset documents, for the ground-truth screen. */
export const GroundTruthPageRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const store = yield* GroundTruthStore
    yield* router.add("GET", "/v1/ground-truth/:id/pages/:file", (_request) =>
      Effect.gen(function* () {
        const params = yield* HttpRouter.params
        const page = Number(/^(\d+)\.png$/.exec(params.file ?? "")?.[1] ?? Number.NaN)
        const bytes = yield* store.pageImage(params.id ?? "", page)
        if (!bytes) return HttpServerResponse.empty({ status: 404 })
        return HttpServerResponse.uint8Array(bytes, {
          contentType: "image/png",
          headers: { "cache-control": "private, max-age=3600" }
        })
      })
    )
  })
)

export const AllHandlers = Layer.mergeAll(
  SystemHandlers,
  ClaimsHandlers,
  EvalsHandlers,
  DemoHandlers,
  GroundTruthHandlers
)
