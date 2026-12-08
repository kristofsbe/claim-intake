/**
 * A stub of the claim-intake API for UI work, implementing the shared
 * `ClaimsApi` contract with `HttpApiBuilder`, so requests and responses are
 * decoded and encoded with the domain Schemas. It runs on plain `node:http`
 * through `HttpRouter.toWebHandler`, so it needs no platform package.
 *
 *   node dev/stub-api.ts            (port 8280, or STUB_PORT)
 *
 * State is in memory and resets on restart or on `POST /__reset` (used by e2e;
 * `POST /__reset?evals=sample` also switches the sample eval reports on).
 *
 * - Uploads (`POST /v1/claims`) walk through received → preparing →
 *   classifying → extracting → validating → decision over about six seconds
 *   (`STUB_SPEED` scales it). Files from `data/documents/` become claims with
 *   their ground-truth values and boxes and the real rules (see `stub/`).
 *   Files named `corrupt*` fail at extraction ("Failed at extract").
 * - Decisions answer with the claim `finalising`, as the server does; about
 *   1.5 s later the "workflow" opens the second-approval or info wait, or
 *   closes the claim. Corrections and re-validation are refused in the second
 *   approval (both approvers must see the same data).
 * - `STUB_EVALS=sample` serves sample eval reports (marked synthetic).
 * - `STUB_DEMO=0` turns demo mode off.
 * - Ground truth (`/v1/ground-truth`): the real dataset in `data/documents/`,
 *   edits kept in memory (see `stub/groundTruth.ts`). `STUB_LABEL_EDITING=0`
 *   simulates a server without LABEL_EDITING (read-only);
 *   `POST /__reset?labelEditing=0` switches it for one test.
 *
 * Page images are served at `pageImagePath(id, page)`: rendered uploads, else
 * `dev/fixtures/pages/<id>-<page>.png`.
 */

import { createServer, type IncomingMessage } from "node:http"
import { Readable } from "node:stream"
import { ActionNotAllowed, ClaimsApi, demoUsers, InvalidUpload, UploadResult } from "@claim-intake/domain"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { demoDocuments } from "./stub/documents.ts"
import { sampleReports } from "./stub/evals.ts"
import * as GroundTruth from "./stub/groundTruth.ts"
import * as Store from "./stub/store.ts"

const PORT = Number(process.env.STUB_PORT ?? 8280)
/** `STUB_DEMO=0` hides "Play demo" (health reports `demoMode: false`). */
const demoMode = process.env.STUB_DEMO !== "0"
/** `STUB_EVALS=sample` serves sample (synthetic) eval reports; empty by default. */
let evalsMode = process.env.STUB_EVALS === "sample" ? "sample" : "empty"

// ---------------------------------------------------------------------------
// Handlers

const SystemHandlers = HttpApiBuilder.group(ClaimsApi, "system", (handlers) =>
  handlers.handleAll({
    health: () =>
      Effect.sync(() => ({
        status: "ok" as const,
        version: "stub",
        llmMode: "replay",
        demoMode,
        labelEditing: GroundTruth.isLabelEditing()
      })),
    users: () => Effect.succeed(demoUsers)
  })
)

const ClaimsHandlers = HttpApiBuilder.group(ClaimsApi, "claims", (handlers) =>
  handlers.handleAll({
    list: ({ query }) => Effect.sync(() => Store.list(query.state)),
    get: ({ params }) => Store.find(params.id),
    // Multipart uploads are handled before the typed API (see the adapter
    // below): the API's multipart decoding needs a real FileSystem.
    upload: () => Effect.fail(new InvalidUpload({ message: "Upload through POST /v1/claims as multipart." })),
    correct: ({ params, payload }) => Store.correct(params.id, payload),
    revalidate: ({ params }) => Store.revalidate(params.id),
    decide: ({ params, payload }) => Store.decide(params.id, payload)
  })
)

const EvalsHandlers = HttpApiBuilder.group(ClaimsApi, "evals", (handlers) =>
  handlers.handleAll({ list: () => Effect.sync(() => (evalsMode === "sample" ? sampleReports : [])) })
)

const DemoHandlers = HttpApiBuilder.group(ClaimsApi, "demo", (handlers) =>
  handlers.handleAll({
    play: () =>
      demoMode
        ? Effect.sync(() => ({ queued: Store.playDemo(demoDocuments) }))
        : Effect.fail(new ActionNotAllowed({ message: "Demo mode is off." }))
  })
)

const GroundTruthHandlers = HttpApiBuilder.group(ClaimsApi, "groundTruth", (handlers) =>
  handlers.handleAll({
    list: () => Effect.sync(() => GroundTruth.list()),
    get: ({ params }) => GroundTruth.get(params.id),
    save: ({ params, payload }) => GroundTruth.save(params.id, payload),
    confirm: ({ params }) => GroundTruth.confirm(params.id)
  })
)

const ApiLive = HttpApiBuilder.layer(ClaimsApi).pipe(
  Layer.provide([SystemHandlers, ClaimsHandlers, EvalsHandlers, DemoHandlers, GroundTruthHandlers]),
  Layer.provide(HttpServer.layerServices)
)

const { handler } = HttpRouter.toWebHandler(ApiLive)

// ---------------------------------------------------------------------------
// node:http adapter

const toRequest = (req: IncomingMessage): Request => {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(key, v)
    else if (value !== undefined) headers.set(key, value)
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD"
  return new Request(new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`), {
    method: req.method ?? "GET",
    headers,
    ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {})
  })
}

const pageRoute = /^\/v1\/claims\/([^/]+)\/pages\/(\d+)\.png$/
/** `groundTruthPagePath(id, page)`: the original page of a dataset document. */
const truthPageRoute = /^\/v1\/ground-truth\/([^/]+)\/pages\/(\d+)\.png$/

const json = (res: import("node:http").ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))

/** `POST /v1/claims` (multipart, field `file`): the upload, outside the typed API. */
const upload = async (req: IncomingMessage, res: import("node:http").ServerResponse) => {
  const form = await toRequest(req)
    .formData()
    .catch(() => null)
  const file = form?.get("file")
  if (!(file instanceof File)) {
    json(
      res,
      400,
      Schema.encodeSync(InvalidUpload)(new InvalidUpload({ message: "Send the file as the multipart field `file`." }))
    )
    return
  }
  const result = Store.ingest({
    fileName: file.name,
    contentType: file.type,
    bytes: new Uint8Array(await file.arrayBuffer())
  })
  if (result instanceof InvalidUpload) json(res, 400, Schema.encodeSync(InvalidUpload)(result))
  else json(res, 200, Schema.encodeSync(UploadResult)(result as UploadResult))
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x")
    const path = url.pathname
    // Test hooks, outside the typed API: restore the fixtures, switch the evals.
    if (path === "/__reset" && req.method === "POST") {
      Store.reset()
      const editing = url.searchParams.get("labelEditing")
      GroundTruth.reset(editing === null ? undefined : editing !== "0")
      evalsMode =
        url.searchParams.get("evals") === "sample" ? "sample" : process.env.STUB_EVALS === "sample" ? "sample" : "empty"
      res.writeHead(204).end()
      return
    }
    if (path === "/v1/claims" && req.method === "POST") {
      await upload(req, res)
      return
    }
    const truthPage = truthPageRoute.exec(path)
    if (truthPage !== null && req.method === "GET") {
      const png = await GroundTruth.pageImage(decodeURIComponent(truthPage[1] ?? ""), Number(truthPage[2]))
      if (png === null) res.writeHead(404).end()
      else res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600" }).end(png)
      return
    }
    const page = pageRoute.exec(path)
    if (page !== null && req.method === "GET") {
      const image = await Store.pageImage(decodeURIComponent(page[1] ?? ""), Number(page[2]))
      if (image === null) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { "content-type": image.contentType, "cache-control": "max-age=3600" }).end(image.bytes)
      return
    }
    const response = await handler(toRequest(req))
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body === null) res.end()
    else Readable.fromWeb(response.body as import("node:stream/web").ReadableStream).pipe(res)
  } catch (error) {
    console.error(error)
    res.writeHead(500).end()
  }
}).listen(PORT, () => {
  console.log(
    `stub API on http://localhost:${PORT} (${Store.size()} claims, ${GroundTruth.list().total} ground-truth documents, evals: ${evalsMode}, demo: ${demoMode}, label editing: ${GroundTruth.isLabelEditing()})`
  )
})
