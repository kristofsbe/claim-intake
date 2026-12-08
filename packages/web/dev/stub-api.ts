/**
 * A stub of the claim-intake API for UI work, implementing the shared
 * `ClaimsApi` contract with `HttpApiBuilder`, so requests and responses are
 * decoded and encoded with the domain Schemas. It runs on plain `node:http`
 * through `HttpRouter.toWebHandler`, so it needs no platform package.
 *
 *   node dev/stub-api.ts            (port 8280, or STUB_PORT)
 *
 * State is in memory and resets on restart or on `POST /__reset` (used by e2e). Page images are served from
 * `dev/fixtures/pages/<id>-<page>.png` at `pageImagePath(id, page)`.
 */

import { readFile } from "node:fs/promises"
import { createServer, type IncomingMessage } from "node:http"
import { join } from "node:path"
import { Readable } from "node:stream"
import {
  ActionNotAllowed,
  type ClaimDetail,
  ClaimDetail as ClaimDetailSchema,
  ClaimNotFound,
  ClaimsApi,
  demoUsers,
  getFieldValue,
  InvalidUpload,
  roleOf,
  setFieldValue,
  type TimelineEvent,
  type UserId
} from "@claim-intake/domain"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { claimFixtures } from "./fixtures/claims.ts"

const PORT = Number(process.env.STUB_PORT ?? 8280)
const pagesDir = join(import.meta.dirname, "fixtures", "pages")

// ---------------------------------------------------------------------------
// In-memory store

const seed = () =>
  claimFixtures.map((f): [string, ClaimDetail] => {
    const claim = Schema.decodeUnknownSync(ClaimDetailSchema)(f)
    return [claim.summary.id, claim]
  })
const store = new Map<string, ClaimDetail>(seed())
const reset = () => {
  store.clear()
  for (const [id, claim] of seed()) store.set(id, claim)
}

const nowIso = () => new Date().toISOString()
let nextEventId = 10_000
const event = (kind: TimelineEvent["kind"], title: string, detail: string, actor: UserId): TimelineEvent => ({
  id: nextEventId++,
  at: nowIso(),
  kind,
  title,
  detail,
  actor,
  ai: null
})

const find = (id: string) =>
  Effect.suspend(() => {
    const claim = store.get(id)
    return claim === undefined ? Effect.fail(new ClaimNotFound({ id })) : Effect.succeed(claim)
  })

const save = (claim: ClaimDetail) =>
  Effect.sync(() => {
    store.set(claim.summary.id, claim)
    return claim
  })

const names: Record<UserId, string> = { hanne: "Hanne", mathieu: "Mathieu", system: "System" }

const isWaiting = (claim: ClaimDetail) =>
  claim.summary.state === "waiting_review" || claim.summary.state === "waiting_second_approval"

const close = (claim: ClaimDetail, outcome: "approved" | "rejected", reason: string, actor: UserId): ClaimDetail => ({
  ...claim,
  summary: {
    ...claim.summary,
    state: "closed",
    finalOutcome: outcome,
    waitingSince: null,
    nextDeadline: null,
    nextDeadlineKind: null,
    assignee: null,
    flags: { reminded: false, escalated: false, stale: false }
  },
  closeReason: reason,
  crmCaseId: outcome === "approved" ? `CRM-${104_900 + Math.floor(Math.random() * 99)}` : claim.crmCaseId,
  timeline: [
    ...claim.timeline,
    event("human_action", `${outcome === "approved" ? "Approved" : "Rejected"} by ${names[actor]}`, reason, actor),
    event("email", "Outcome sent to claimant", "", "system"),
    event("closed", `Closed as ${outcome}`, "", "system")
  ]
})

const decide = Effect.fn("decide")(function* (
  id: string,
  request: {
    readonly actor: UserId
    readonly action: "approve" | "reject" | "request_info"
    readonly reason: string | null
  }
) {
  const claim = yield* find(id)
  const { action, actor, reason } = request
  if (!isWaiting(claim)) {
    return yield* new ActionNotAllowed({
      message: `Claim is ${claim.summary.state.replaceAll("_", " ")}, not waiting for a decision.`
    })
  }
  if (action !== "approve" && (reason === null || reason.trim() === "")) {
    return yield* new ActionNotAllowed({ message: "A reason is required." })
  }
  if (claim.summary.state === "waiting_second_approval") {
    if (roleOf(actor) !== "manager") {
      return yield* new ActionNotAllowed({ message: "The second approval must come from a manager." })
    }
    if (claim.firstApprovalBy === actor) {
      return yield* new ActionNotAllowed({ message: "The second approval must come from someone else." })
    }
  }
  if (action === "approve") {
    if (claim.summary.state === "waiting_review" && claim.decision?.requiresSecondApproval === true) {
      return yield* save({
        ...claim,
        firstApprovalBy: actor,
        summary: {
          ...claim.summary,
          state: "waiting_second_approval",
          waitingSince: nowIso(),
          assignee: "mathieu",
          nextDeadline: new Date(Date.now() + 2 * 3600_000).toISOString(),
          nextDeadlineKind: "reminder"
        },
        timeline: [
          ...claim.timeline,
          event("human_action", `Approved by ${names[actor]}`, "First approval", actor),
          event("wait_started", "Waiting for second approval", "Assigned to Mathieu", "system")
        ]
      })
    }
    return yield* save(close(claim, "approved", reason ?? "Approved after review", actor))
  }
  if (action === "reject") return yield* save(close(claim, "rejected", reason ?? "", actor))
  return yield* save({
    ...claim,
    summary: {
      ...claim.summary,
      state: "waiting_info",
      waitingSince: nowIso(),
      nextDeadline: new Date(Date.now() + 24 * 3600_000).toISOString(),
      nextDeadlineKind: "reminder"
    },
    timeline: [
      ...claim.timeline,
      event("human_action", `Info requested by ${names[actor]}`, reason ?? "", actor),
      event("email", "Info request sent to claimant", "", "system"),
      event("wait_started", "Waiting for the claimant", "", "system")
    ]
  })
})

// ---------------------------------------------------------------------------
// Handlers

const SystemHandlers = HttpApiBuilder.group(ClaimsApi, "system", (handlers) =>
  handlers.handleAll({
    health: () => Effect.succeed({ status: "ok" as const, version: "stub", llmMode: "replay", demoMode: true }),
    users: () => Effect.succeed(demoUsers)
  })
)

const ClaimsHandlers = HttpApiBuilder.group(ClaimsApi, "claims", (handlers) =>
  handlers.handleAll({
    list: ({ query }) =>
      Effect.sync(() =>
        Array.from(store.values())
          .map((c) => c.summary)
          .filter((s) => query.state === undefined || s.state === query.state)
          .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      ),
    get: ({ params }) => find(params.id),
    upload: () => Effect.fail(new InvalidUpload({ message: "Uploads are not supported by the stub API." })),
    correct: Effect.fn(function* ({ params, payload }) {
      const claim = yield* find(params.id)
      if (claim.extraction === null) return yield* new ActionNotAllowed({ message: "Nothing extracted yet." })
      const before = getFieldValue(claim.extraction.values, payload.path)
      const values = setFieldValue(claim.extraction.values, payload.path, payload.value)
      return yield* save({
        ...claim,
        extraction: { ...claim.extraction, values },
        corrections: [
          ...claim.corrections,
          { at: nowIso(), actor: payload.actor, path: payload.path, before, after: payload.value }
        ],
        timeline: [
          ...claim.timeline,
          event("correction", `Corrected ${payload.path}`, String(payload.value), payload.actor)
        ]
      })
    }),
    revalidate: ({ params }) => find(params.id),
    decide: ({ params, payload }) => decide(params.id, payload)
  })
)

const EvalsHandlers = HttpApiBuilder.group(ClaimsApi, "evals", (handlers) =>
  handlers.handleAll({ list: () => Effect.succeed([]) })
)

const DemoHandlers = HttpApiBuilder.group(ClaimsApi, "demo", (handlers) =>
  handlers.handleAll({ play: () => Effect.succeed({ queued: 0 }) })
)

const ApiLive = HttpApiBuilder.layer(ClaimsApi).pipe(
  Layer.provide([SystemHandlers, ClaimsHandlers, EvalsHandlers, DemoHandlers]),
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

createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? "/", "http://x").pathname
    // Test hook, outside the typed API: restore the fixtures.
    if (path === "/__reset" && req.method === "POST") {
      reset()
      res.writeHead(204).end()
      return
    }
    const page = pageRoute.exec(path)
    if (page !== null && req.method === "GET") {
      const file = join(pagesDir, `${decodeURIComponent(page[1] ?? "")}-${page[2]}.png`)
      const png = await readFile(file).catch(() => null)
      if (png === null) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600" }).end(png)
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
  console.log(`stub API on http://localhost:${PORT} (${store.size} claims)`)
})
