/**
 * Fixture tests for the Dataverse and Salesforce adapters: a fake HttpClient
 * answers like the real APIs do (shapes taken from their documentation) and
 * records every request, so we can assert on URLs, verbs, headers and bodies.
 * These adapters have not run against a real tenant.
 */
import { assert, describe, it } from "@effect/vitest"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { type CaseInput, Crm } from "../../src/crm/Crm.ts"

interface Recorded {
  readonly method: string
  readonly url: string
  readonly headers: Record<string, string>
  readonly body: unknown
}

const fakeHttp = (recorded: Array<Recorded>, respond: (r: Recorded, n: number) => { status: number; body: unknown }) =>
  Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((request, url) =>
      Effect.sync(() => {
        const body = request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : null
        const rec = { method: request.method, url: url.toString(), headers: { ...request.headers }, body }
        recorded.push(rec)
        const { status, body: out } = respond(rec, recorded.length)
        return HttpClientResponse.fromWeb(
          request,
          new Response(status === 204 ? null : JSON.stringify(out), {
            status,
            headers: { "content-type": "application/json" }
          })
        )
      })
    )
  )

const input: CaseInput = {
  claimId: "0b9e2c4e-claim",
  title: "Warranty claim NW-2114-00387-6",
  description: "Flow sensor defect",
  outcome: "approved",
  customerEmail: "an@peeters.example",
  amount: 215,
  serialNumber: "NW-2114-00387-6",
  note: "Extracted with strategy B; all rules passed.",
  attachment: { fileName: "claim.pdf", mediaType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }
}

const config = (env: Record<string, string>) => ConfigProvider.layer(ConfigProvider.fromEnv({ env }))

describe("Dataverse adapter", () => {
  it.effect("upserts the incident by alternate key and attaches the document once", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = []
      let exists = false
      const http = fakeHttp(recorded, (r) => {
        if (r.method === "PATCH") {
          const status = exists ? 200 : 201
          exists = true
          return { status, body: { incidentid: "5a1c0000-0000-0000-0000-000000000001", ticketnumber: "CAS-01024-X7Q" } }
        }
        if (r.method === "GET") return { status: 200, body: { value: [{ annotationid: "n1" }] } }
        return { status: 204, body: {} }
      })
      const layer = Crm.layerDataverse.pipe(
        Layer.provide(http),
        Layer.provide(config({ DATAVERSE_URL: "https://calora.crm4.dynamics.com", DATAVERSE_TOKEN: "test-token" }))
      )
      const first = yield* Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer))
      const second = yield* Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer))

      assert.deepStrictEqual(first, { caseId: "CAS-01024-X7Q", adapter: "dataverse", created: true })
      assert.deepStrictEqual(second, { caseId: "CAS-01024-X7Q", adapter: "dataverse", created: false })
      assert.strictEqual(recorded.length, 4, "upsert, annotation, upsert, lookup (no second annotation)")
      assert.strictEqual(recorded[3]!.method, "GET")
      assert.match(recorded[3]!.url, /annotations\?/)
      const [upsert, note] = recorded
      assert.strictEqual(upsert!.method, "PATCH")
      assert.strictEqual(
        upsert!.url,
        "https://calora.crm4.dynamics.com/api/data/v9.2/incidents(calora_claimid='0b9e2c4e-claim')"
      )
      assert.strictEqual(upsert!.headers.authorization, "Bearer test-token")
      assert.strictEqual(upsert!.headers["odata-version"], "4.0")
      assert.strictEqual(upsert!.headers.prefer, "return=representation")
      assert.deepInclude(upsert!.body as object, { title: input.title, calora_outcome: "approved", calora_amount: 215 })
      assert.strictEqual(note!.method, "POST")
      assert.match(note!.url, /\/annotations$/)
      assert.deepInclude(note!.body as object, {
        filename: "claim.pdf",
        documentbody: "JVBERg==",
        "objectid_incident@odata.bind": "/incidents(5a1c0000-0000-0000-0000-000000000001)"
      })
    })
  )

  it.effect("attaches the document on a retry when the first attempt crashed before attaching", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = []
      const http = fakeHttp(recorded, (r) =>
        r.method === "PATCH"
          ? { status: 200, body: { incidentid: "5a1c0000-0000-0000-0000-000000000002", ticketnumber: "CAS-2" } }
          : r.method === "GET"
            ? { status: 200, body: { value: [] } }
            : { status: 204, body: {} }
      )
      const layer = Crm.layerDataverse.pipe(
        Layer.provide(http),
        Layer.provide(config({ DATAVERSE_URL: "https://x.example", DATAVERSE_TOKEN: "t" }))
      )
      const ref = yield* Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer))
      assert.isFalse(ref.created)
      assert.deepStrictEqual(
        recorded.map((r) => r.method),
        ["PATCH", "GET", "POST"]
      )
    })
  )

  it.effect("maps HTTP failures to CrmUnavailable", () =>
    Effect.gen(function* () {
      const layer = Crm.layerDataverse.pipe(
        Layer.provide(fakeHttp([], () => ({ status: 503, body: { error: { message: "Service unavailable" } } }))),
        Layer.provide(config({ DATAVERSE_URL: "https://x.example", DATAVERSE_TOKEN: "t" }))
      )
      const error = yield* Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer), Effect.flip)
      assert.strictEqual(error._tag, "CrmUnavailable")
      assert.strictEqual(error._tag === "CrmUnavailable" ? error.adapter : null, "dataverse")
    })
  )
})

describe("Salesforce adapter", () => {
  it.effect("upserts the Case by external id and links a ContentVersion once", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = []
      let exists = false
      const http = fakeHttp(recorded, (r) => {
        if (r.method === "PATCH") {
          const status = exists ? 200 : 201
          exists = true
          return { status, body: { id: "5003X00002abcDEF", success: true, errors: [], created: status === 201 } }
        }
        if (r.method === "GET") return { status: 200, body: { totalSize: 1, records: [{ Id: "06A" }] } }
        return { status: 201, body: { id: "0683X00000xyz123", success: true, errors: [] } }
      })
      const layer = Crm.layerSalesforce.pipe(
        Layer.provide(http),
        Layer.provide(
          config({ SALESFORCE_INSTANCE_URL: "https://calora.my.salesforce.com", SALESFORCE_TOKEN: "sf-token" })
        )
      )
      const run = Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer))
      const first = yield* run
      const second = yield* run
      assert.isTrue(first.created)
      assert.isFalse(second.created)
      assert.strictEqual(first.caseId, "5003X00002abcDEF")
      assert.strictEqual(recorded.length, 4)
      assert.strictEqual(recorded[3]!.method, "GET")
      assert.strictEqual(
        recorded[0]!.url,
        "https://calora.my.salesforce.com/services/data/v62.0/sobjects/Case/Calora_Claim_Id__c/0b9e2c4e-claim"
      )
      assert.deepInclude(recorded[0]!.body as object, { Subject: input.title, Status: "Approved", Origin: "Web" })
      assert.match(recorded[1]!.url, /\/sobjects\/ContentVersion$/)
      assert.deepInclude(recorded[1]!.body as object, {
        FirstPublishLocationId: "5003X00002abcDEF",
        VersionData: "JVBERg=="
      })
    })
  )
})
