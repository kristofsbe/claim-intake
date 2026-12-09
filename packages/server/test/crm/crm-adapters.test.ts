/**
 * Fixture tests for the Dataverse and Salesforce adapters: a fake HttpClient
 * answers like the real APIs do (shapes taken from their documentation) and
 * records every request, so we can assert on URLs, verbs, headers and bodies.
 * Token, environment-check and account-lookup requests are answered here and
 * left out of `recorded`, so the assertions read as the CRM calls only.
 * `pnpm crm:verify` checks the same adapters against the trial orgs.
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

const tokens: Array<Recorded> = []

/** Infrastructure calls every live adapter makes: token, environment check, intake account. */
const infra = (rec: Recorded): { status: number; body: unknown } | null => {
  if (rec.url.includes("/oauth2/")) return { status: 200, body: { access_token: "test-token", token_type: "Bearer" } }
  if (rec.url.includes("RetrieveCurrentOrganization"))
    return { status: 200, body: { Detail: { FriendlyName: orgName, UniqueName: "unq0001" } } }
  if (rec.url.includes("/accounts?")) return { status: 200, body: { value: [{ accountid: "acc-1" }] } }
  return null
}
let orgName = "Calora CS trial"

const fakeHttp = (recorded: Array<Recorded>, respond: (r: Recorded, n: number) => { status: number; body: unknown }) =>
  Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((request, url) =>
      Effect.sync(() => {
        const text = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : null
        const body =
          text === null ? null : text.startsWith("{") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text))
        const rec = { method: request.method, url: url.toString(), headers: { ...request.headers }, body }
        const answer = infra(rec)
        if (answer) tokens.push(rec)
        else recorded.push(rec)
        const { status, body: out } = answer ?? respond(rec, recorded.length)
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

const dataverseEnv = (url = "https://calora.crm4.dynamics.com") =>
  config({
    DATAVERSE_URL: url,
    DATAVERSE_ENV_NAME: "Calora CS trial",
    DATAVERSE_TENANT_ID: "tenant-1",
    DATAVERSE_CLIENT_ID: "client-1",
    DATAVERSE_CLIENT_SECRET: "secret-1"
  })
const salesforceEnv = config({
  SALESFORCE_INSTANCE_URL: "https://calora.my.salesforce.com/",
  SALESFORCE_CLIENT_ID: "sf-client",
  SALESFORCE_CLIENT_SECRET: "sf-secret"
})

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
      const layer = Crm.layerDataverse.pipe(Layer.provide(http), Layer.provide(dataverseEnv()))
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
        "https://calora.crm4.dynamics.com/api/data/v9.2/incidents(cal_claimid='0b9e2c4e-claim')"
      )
      assert.strictEqual(upsert!.headers.authorization, "Bearer test-token")
      assert.strictEqual(upsert!.headers["odata-version"], "4.0")
      assert.strictEqual(upsert!.headers.prefer, "return=representation")
      assert.deepInclude(upsert!.body as object, {
        title: input.title,
        cal_outcome: "approved",
        cal_amount: 215,
        "customerid_account@odata.bind": "/accounts(acc-1)"
      })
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
      const layer = Crm.layerDataverse.pipe(Layer.provide(http), Layer.provide(dataverseEnv("https://x.example")))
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
        Layer.provide(dataverseEnv("https://x.example"))
      )
      const error = yield* Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer), Effect.flip)
      assert.strictEqual(error._tag, "CrmUnavailable")
      assert.strictEqual(error._tag === "CrmUnavailable" ? error.adapter : null, "dataverse")
      assert.include(error.message, "Service unavailable", "the API's explanation is in the message")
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
      const layer = Crm.layerSalesforce.pipe(Layer.provide(http), Layer.provide(salesforceEnv))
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
      assert.deepInclude(recorded[0]!.body as object, {
        Subject: input.title,
        Status: "Closed",
        Calora_Outcome__c: "approved",
        Origin: "Web"
      })
      assert.strictEqual(recorded[0]!.headers.authorization, "Bearer test-token")
      assert.match(recorded[1]!.url, /\/sobjects\/ContentVersion$/)
      assert.deepInclude(recorded[1]!.body as object, {
        FirstPublishLocationId: "5003X00002abcDEF",
        VersionData: "JVBERg=="
      })
    })
  )
})

describe("live CRM auth", () => {
  const ok = (r: Recorded) =>
    r.method === "PATCH"
      ? { status: 201, body: { incidentid: "i1", id: "5003X" } }
      : r.method === "GET"
        ? { status: 200, body: { value: [], totalSize: 0 } }
        : { status: 201, body: { id: "x" } }

  it.effect("Dataverse: one client-credentials token for the environment, reused across cases", () =>
    Effect.gen(function* () {
      tokens.length = 0
      const layer = Crm.layerDataverse.pipe(Layer.provide(fakeHttp([], ok)), Layer.provide(dataverseEnv()))
      yield* Effect.gen(function* () {
        const crm = yield* Crm
        yield* crm.createCase(input)
        yield* crm.createCase({ ...input, claimId: "other" })
      }).pipe(Effect.provide(layer))
      const tokenCalls = tokens.filter((t) => t.url.includes("/oauth2/"))
      assert.strictEqual(tokenCalls.length, 1)
      assert.strictEqual(tokenCalls[0]!.url, "https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token")
      assert.deepStrictEqual(tokenCalls[0]!.body, {
        grant_type: "client_credentials",
        client_id: "client-1",
        client_secret: "secret-1",
        scope: "https://calora.crm4.dynamics.com/.default"
      })
      assert.strictEqual(tokens.filter((t) => t.url.includes("RetrieveCurrentOrganization")).length, 1)
    })
  )

  it.effect("Dataverse: refuses to write when the organisation isn't DATAVERSE_ENV_NAME", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = []
      orgName = "Contoso Production"
      const layer = Crm.layerDataverse.pipe(Layer.provide(fakeHttp(recorded, ok)), Layer.provide(dataverseEnv()))
      const error = yield* Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer), Effect.flip, Effect.ensuring(Effect.sync(() => (orgName = "Calora CS trial"))))
      assert.strictEqual(error._tag, "CrmUnavailable")
      assert.match(error.message, /Refusing to write/)
      assert.deepStrictEqual(recorded, [], "no CRM call at all")
    })
  )

  it.effect("Salesforce: client-credentials token from the My Domain URL", () =>
    Effect.gen(function* () {
      tokens.length = 0
      const layer = Crm.layerSalesforce.pipe(Layer.provide(fakeHttp([], ok)), Layer.provide(salesforceEnv))
      yield* Effect.gen(function* () {
        return yield* (yield* Crm).createCase(input)
      }).pipe(Effect.provide(layer))
      assert.strictEqual(tokens.length, 1)
      assert.strictEqual(tokens[0]!.url, "https://calora.my.salesforce.com/services/oauth2/token")
      assert.deepStrictEqual(tokens[0]!.body, {
        grant_type: "client_credentials",
        client_id: "sf-client",
        client_secret: "sf-secret"
      })
    })
  )
})
