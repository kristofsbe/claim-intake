/**
 * `pnpm crm:verify` against small in-memory imitations of the Salesforce and
 * Dataverse APIs (only the calls the adapter and the script make). Checks the
 * script's own queries and its idempotency checks, then `--cleanup`.
 */
import { assert, describe, it } from "@effect/vitest"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { program } from "../../scripts/crm/verify.ts"
import { Crm } from "../../src/crm/Crm.ts"

type Reply = { status: number; body?: unknown }
type Handler = (method: string, url: string, body: Record<string, unknown> | null) => Reply

const fake = (handle: Handler) =>
  Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((request, url) =>
      Effect.sync(() => {
        const text = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : null
        const body = text?.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null
        const { status, body: out } = handle(request.method, decodeURIComponent(url.toString()), body)
        return HttpClientResponse.fromWeb(
          request,
          new Response(status === 204 ? null : JSON.stringify(out ?? {}), {
            status,
            headers: { "content-type": "application/json" }
          })
        )
      })
    )
  )

const salesforce = () => {
  const cases = new Map<string, { id: string; key: string }>()
  const docs = new Map<string, string>() // document id → case id
  let n = 0
  const handle: Handler = (method, url, body) => {
    if (url.includes("/oauth2/token")) return { status: 200, body: { access_token: "t" } }
    const upsert = url.match(/\/sobjects\/Case\/Calora_Claim_Id__c\/(.+)$/)
    if (method === "PATCH" && upsert) {
      const key = upsert[1]!
      const existing = cases.get(key)
      if (existing) return { status: 200, body: { id: existing.id } }
      const id = `500${++n}`
      cases.set(key, { id, key })
      return { status: 201, body: { id } }
    }
    if (method === "POST" && url.endsWith("/sobjects/ContentVersion")) {
      docs.set(`069${++n}`, String(body?.FirstPublishLocationId))
      return { status: 201, body: { id: `068${n}` } }
    }
    const q = url.match(/\/query\?q=(.+)$/)?.[1]
    if (q) {
      const link = q.match(/LinkedEntityId = '(.+)'/)
      if (link) return records([...docs].filter(([, c]) => c === link[1]).map(([d]) => ({ ContentDocumentId: d })))
      const exact = q.match(/Calora_Claim_Id__c = '(.+)'/)
      if (exact) return records([...cases.values()].filter((c) => c.key === exact[1]).map((c) => ({ Id: c.id })))
      const like = q.match(/Calora_Claim_Id__c LIKE '(.+)%'/)
      if (like) return records([...cases.values()].filter((c) => c.key.startsWith(like[1]!)).map((c) => ({ Id: c.id })))
    }
    const delDoc = url.match(/\/sobjects\/ContentDocument\/(.+)$/)
    if (method === "DELETE" && delDoc) return docs.delete(delDoc[1]!) ? { status: 204 } : { status: 404 }
    const delCase = url.match(/\/sobjects\/Case\/(.+)$/)
    if (method === "DELETE" && delCase) {
      for (const [k, c] of cases) if (c.id === delCase[1]) cases.delete(k)
      return { status: 204 }
    }
    return { status: 500, body: { unexpected: `${method} ${url}` } }
  }
  const records = (rs: ReadonlyArray<unknown>) => ({ status: 200, body: { totalSize: rs.length, records: rs } })
  return { handle, cases, docs }
}

const dataverse = (orgName = "Calora CS trial") => {
  const incidents = new Map<string, { id: string; key: string }>()
  const notes = new Map<string, string>() // note id → incident id
  const writes: Array<string> = []
  let n = 0
  const handle: Handler = (method, url, body) => {
    if (url.includes("/oauth2/v2.0/token")) return { status: 200, body: { access_token: "t" } }
    if (url.includes("RetrieveCurrentOrganization"))
      return { status: 200, body: { Detail: { FriendlyName: orgName, UniqueName: "unq1" } } }
    if (url.includes("/accounts?")) return { status: 200, body: { value: [{ accountid: "acc-1" }] } }
    if (method !== "GET") writes.push(`${method} ${url}`)
    const upsert = url.match(/\/incidents\(cal_claimid='(.+)'\)$/)
    if (method === "PATCH" && upsert) {
      const key = upsert[1]!
      const existing = incidents.get(key)
      if (existing) return { status: 200, body: { incidentid: existing.id, ticketnumber: `CAS-${existing.id}` } }
      const id = `inc-${++n}`
      incidents.set(key, { id, key })
      return { status: 201, body: { incidentid: id, ticketnumber: `CAS-${id}` } }
    }
    if (method === "POST" && url.endsWith("/annotations")) {
      const target = String(body?.["objectid_incident@odata.bind"]).match(/incidents\((.+)\)/)![1]!
      notes.set(`note-${++n}`, target)
      return { status: 204 }
    }
    const byIncident = url.match(/\/annotations\?.*_objectid_value eq ([^ &]+)/)
    if (method === "GET" && byIncident)
      return list([...notes].filter(([, i]) => i === byIncident[1]).map(([id]) => ({ annotationid: id })))
    const exact = url.match(/\/incidents\?.*cal_claimid eq '(.+)'/)
    if (method === "GET" && exact)
      return list([...incidents.values()].filter((i) => i.key === exact[1]).map((i) => ({ incidentid: i.id })))
    const prefix = url.match(/startswith\(cal_claimid,'(.+)'\)/)
    if (method === "GET" && prefix)
      return list(
        [...incidents.values()].filter((i) => i.key.startsWith(prefix[1]!)).map((i) => ({ incidentid: i.id }))
      )
    const delNote = url.match(/\/annotations\((.+)\)$/)
    if (method === "DELETE" && delNote) return notes.delete(delNote[1]!) ? { status: 204 } : { status: 404 }
    const delIncident = url.match(/\/incidents\((.+)\)$/)
    if (method === "DELETE" && delIncident) {
      for (const [k, i] of incidents) if (i.id === delIncident[1]) incidents.delete(k)
      for (const [id, i] of notes) if (i === delIncident[1]) notes.delete(id)
      return { status: 204 }
    }
    return { status: 500, body: { unexpected: `${method} ${url}` } }
  }
  const list = (rows: ReadonlyArray<unknown>) => ({ status: 200, body: { value: rows } })
  return { handle, incidents, notes, writes }
}

const env = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      SALESFORCE_INSTANCE_URL: "https://sf.example",
      SALESFORCE_CLIENT_ID: "c",
      SALESFORCE_CLIENT_SECRET: "s",
      DATAVERSE_URL: "https://dv.example",
      DATAVERSE_ENV_NAME: "Calora CS trial",
      DATAVERSE_TENANT_ID: "t",
      DATAVERSE_CLIENT_ID: "c",
      DATAVERSE_CLIENT_SECRET: "s"
    }
  })
)

const withCrm = (crm: typeof Crm.layerSalesforce, handle: Handler) => {
  const http = fake(handle)
  return Layer.mergeAll(crm.pipe(Layer.provide(http)), http).pipe(Layer.provideMerge(env))
}

describe("crm:verify", () => {
  it.effect("Salesforce: passes against an idempotent org, then cleans up", () =>
    Effect.gen(function* () {
      const org = salesforce()
      const layer = withCrm(Crm.layerSalesforce, org.handle)
      assert.strictEqual(yield* program("salesforce", false).pipe(Effect.provide(layer)), 0)
      assert.strictEqual(org.cases.size, 1)
      assert.strictEqual(org.docs.size, 1)
      yield* program("salesforce", true).pipe(Effect.provide(layer))
      assert.strictEqual(org.cases.size, 0)
      assert.strictEqual(org.docs.size, 0, "files are deleted with their case")
    })
  )

  it.effect("Dataverse: passes against an idempotent org, then cleans up", () =>
    Effect.gen(function* () {
      const org = dataverse()
      const layer = withCrm(Crm.layerDataverse, org.handle)
      assert.strictEqual(yield* program("dataverse", false).pipe(Effect.provide(layer)), 0)
      assert.strictEqual(org.incidents.size, 1)
      assert.strictEqual(org.notes.size, 1)
      yield* program("dataverse", true).pipe(Effect.provide(layer))
      assert.strictEqual(org.incidents.size, 0)
    })
  )

  it.effect("Dataverse: a different environment stops it before any write", () =>
    Effect.gen(function* () {
      const org = dataverse("Contoso Production")
      const exit = yield* program("dataverse", false).pipe(
        Effect.provide(withCrm(Crm.layerDataverse, org.handle)),
        Effect.exit
      )
      assert.isTrue(exit._tag === "Failure")
      assert.deepStrictEqual(org.writes, [])
    })
  )

  it.effect("reports a failure when the org creates a second case", () =>
    Effect.gen(function* () {
      const org = salesforce()
      // An org without a working external id: every upsert creates a new case.
      const broken: Handler = (method, url, body) => {
        if (method === "PATCH") org.cases.clear()
        return org.handle(method, url, body)
      }
      const failed = yield* program("salesforce", false).pipe(Effect.provide(withCrm(Crm.layerSalesforce, broken)))
      assert.isAbove(failed, 0)
    })
  )
})
