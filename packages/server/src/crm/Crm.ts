/**
 * CRM case creation. Every adapter is idempotent on the claim id, so a
 * workflow replay after a crash can never create a second case:
 *
 * - `layerPostgres` (default): a `crm_cases` table keyed by claim id.
 * - `layerDataverse`: upsert of an `incident` by alternate key
 *   `calora_claimid`, plus an annotation carrying the document.
 * - `layerSalesforce`: upsert of a `Case` by external id `Calora_Claim_Id__c`,
 *   plus a ContentVersion linked to the case.
 *
 * The Dataverse and Salesforce adapters are tested against recorded request
 * fixtures only; they have not run against real tenants.
 */
import { Config, Context, Effect, Layer, Redacted, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { SqlClient } from "effect/sql"

export class CrmUnavailable extends Schema.TaggedError<CrmUnavailable>()("CrmUnavailable", {
  adapter: Schema.String,
  message: Schema.String
}) {}

export interface CaseInput {
  readonly claimId: string
  readonly title: string
  readonly description: string
  readonly outcome: "approved" | "rejected"
  readonly customerEmail: string | null
  readonly amount: number | null
  readonly serialNumber: string | null
  readonly note: string
  readonly attachment: { readonly fileName: string; readonly mediaType: string; readonly bytes: Uint8Array }
}

export interface CaseRef {
  readonly caseId: string
  readonly adapter: string
  /** False when the case already existed (replay). */
  readonly created: boolean
}

export class Crm extends Context.Service<
  Crm,
  { createCase(input: CaseInput): Effect.Effect<CaseRef, CrmUnavailable> }
>()("claim-intake/crm/Crm") {
  static readonly layerPostgres = Layer.effect(
    Crm,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const createCase = Effect.fn("Crm.createCase")(
        function* (input: CaseInput) {
          const caseId = `CAS-${input.claimId.slice(0, 8).toUpperCase()}`
          const payload = JSON.stringify({
            title: input.title,
            description: input.description,
            outcome: input.outcome,
            customerEmail: input.customerEmail,
            amount: input.amount,
            serialNumber: input.serialNumber,
            note: input.note,
            attachment: {
              fileName: input.attachment.fileName,
              mediaType: input.attachment.mediaType,
              size: input.attachment.bytes.length
            }
          })
          const inserted = yield* sql<{ case_id: string }>`
          INSERT INTO crm_cases (claim_id, case_id, adapter, payload)
          VALUES (${input.claimId}, ${caseId}, 'postgres', ${payload}::jsonb)
          ON CONFLICT (claim_id) DO NOTHING
          RETURNING case_id`
          if (inserted.length > 0) return { caseId, adapter: "postgres", created: true }
          const existing = yield* sql<{
            case_id: string
          }>`SELECT case_id FROM crm_cases WHERE claim_id = ${input.claimId}`
          return { caseId: existing[0]?.case_id ?? caseId, adapter: "postgres", created: false }
        },
        Effect.mapError((e) => new CrmUnavailable({ adapter: "postgres", message: e.message }))
      )
      return Crm.of({ createCase })
    })
  )

  static readonly layerMemory = (cases: Map<string, CaseInput & { caseId: string }>) =>
    Layer.succeed(Crm)(
      Crm.of({
        createCase: (input) =>
          Effect.sync(() => {
            const existing = cases.get(input.claimId)
            if (existing) return { caseId: existing.caseId, adapter: "memory", created: false }
            const caseId = `CAS-${input.claimId.slice(0, 8).toUpperCase()}`
            cases.set(input.claimId, { ...input, caseId })
            return { caseId, adapter: "memory", created: true }
          })
      })
    )

  /** Microsoft Dataverse (Dynamics 365 Customer Service) Web API. */
  static readonly layerDataverse = Layer.effect(
    Crm,
    Effect.gen(function* () {
      const baseUrl = yield* Config.String("DATAVERSE_URL")
      const token = yield* Config.Redacted("DATAVERSE_TOKEN")
      const http = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest((r) =>
          r.pipe(
            HttpClientRequest.prependUrl(`${baseUrl}/api/data/v9.2`),
            HttpClientRequest.bearerToken(Redacted.value(token)),
            HttpClientRequest.setHeaders({
              "OData-Version": "4.0",
              "OData-MaxVersion": "4.0",
              Accept: "application/json"
            })
          )
        ),
        HttpClient.filterStatusOk
      )
      const createCase = Effect.fn("Crm.dataverse.createCase")(
        function* (input: CaseInput) {
          const key = `incidents(calora_claimid='${encodeURIComponent(input.claimId)}')`
          // PATCH on an alternate key is an upsert; `Prefer: return=representation` returns the row.
          const response = yield* HttpClientRequest.patch(`/${key}`).pipe(
            HttpClientRequest.setHeader("Prefer", "return=representation"),
            HttpClientRequest.bodyJsonUnsafe({
              title: input.title,
              description: input.description,
              calora_outcome: input.outcome,
              calora_amount: input.amount,
              calora_serialnumber: input.serialNumber
            }),
            http.execute
          )
          const created = response.status === 201
          const row = (yield* response.json) as { incidentid: string; ticketnumber?: string }
          // Attach the document unless it's already there (a retry after a crash
          // between the upsert and the attachment must still attach it).
          const existing = created
            ? { value: [] }
            : ((yield* (yield* http.get(
                `/annotations?$select=annotationid&$top=1&$filter=_objectid_value eq ${row.incidentid} and filename eq '${input.attachment.fileName.replace(/'/g, "''")}'`
              )).json) as { value: ReadonlyArray<unknown> })
          if (existing.value.length === 0) {
            yield* HttpClientRequest.post("/annotations").pipe(
              HttpClientRequest.bodyJsonUnsafe({
                subject: "Claim document and extraction note",
                notetext: input.note,
                filename: input.attachment.fileName,
                mimetype: input.attachment.mediaType,
                documentbody: Buffer.from(input.attachment.bytes).toString("base64"),
                "objectid_incident@odata.bind": `/incidents(${row.incidentid})`
              }),
              http.execute
            )
          }
          return { caseId: row.ticketnumber ?? row.incidentid, adapter: "dataverse", created }
        },
        Effect.mapError((e) => new CrmUnavailable({ adapter: "dataverse", message: e.message }))
      )
      return Crm.of({ createCase })
    })
  )

  /** Salesforce Service Cloud REST API. */
  static readonly layerSalesforce = Layer.effect(
    Crm,
    Effect.gen(function* () {
      const instanceUrl = yield* Config.String("SALESFORCE_INSTANCE_URL")
      const token = yield* Config.Redacted("SALESFORCE_TOKEN")
      const http = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest((r) =>
          r.pipe(
            HttpClientRequest.prependUrl(`${instanceUrl}/services/data/v62.0`),
            HttpClientRequest.bearerToken(Redacted.value(token)),
            HttpClientRequest.acceptJson
          )
        ),
        HttpClient.filterStatusOk
      )
      const createCase = Effect.fn("Crm.salesforce.createCase")(
        function* (input: CaseInput) {
          // Upsert by external id: 201 when created, 200 when it already existed.
          const response = yield* HttpClientRequest.patch(
            `/sobjects/Case/Calora_Claim_Id__c/${encodeURIComponent(input.claimId)}`
          ).pipe(
            HttpClientRequest.bodyJsonUnsafe({
              Subject: input.title,
              Description: input.description,
              Origin: "Web",
              Status: input.outcome === "approved" ? "Approved" : "Rejected",
              SuppliedEmail: input.customerEmail,
              Calora_Amount__c: input.amount,
              Calora_Serial__c: input.serialNumber
            }),
            http.execute
          )
          const created = response.status === 201
          const body = (yield* response.json) as { id: string }
          const existing = created
            ? { totalSize: 0 }
            : ((yield* (yield* http.get(
                `/query?q=${encodeURIComponent(`SELECT Id FROM ContentDocumentLink WHERE LinkedEntityId = '${body.id}'`)}`
              )).json) as { totalSize: number })
          if (existing.totalSize === 0) {
            yield* HttpClientRequest.post("/sobjects/ContentVersion").pipe(
              HttpClientRequest.bodyJsonUnsafe({
                Title: input.attachment.fileName,
                PathOnClient: input.attachment.fileName,
                VersionData: Buffer.from(input.attachment.bytes).toString("base64"),
                FirstPublishLocationId: body.id,
                Description: input.note
              }),
              http.execute
            )
          }
          return { caseId: body.id, adapter: "salesforce", created }
        },
        Effect.mapError((e) => new CrmUnavailable({ adapter: "salesforce", message: e.message }))
      )
      return Crm.of({ createCase })
    })
  )
}

export const responseJson = HttpClientResponse.schemaBodyJson
