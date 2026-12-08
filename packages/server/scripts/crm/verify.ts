/**
 * `pnpm crm:verify salesforce|dataverse [--live] [--cleanup]`: runs the live
 * CRM adapter against the trial org and checks that it is idempotent.
 * Without `--live` it prints the plan and checks the variables only.
 *
 * With --live, for a fresh claim id `verify-<date>-<random>`:
 *   1. createCase → a new case, created = true;
 *   2. createCase again → the same case, created = false; exactly one case
 *      with that key and exactly one attached document;
 *   3. delete the document (as if the first run crashed between the upsert and
 *      the attachment), createCase again → still one case, one document.
 * Dataverse checks DATAVERSE_ENV_NAME before anything is written.
 *
 * --cleanup deletes every case whose claim id starts with `verify-` and its
 * documents. Fields, roles and the intake account stay (pnpm crm:setup).
 */
import { randomBytes } from "node:crypto"
import { Console, Effect, Layer } from "effect"
import { FetchHttpClient, HttpClientRequest } from "effect/http"
import { type CaseInput, Crm } from "../../src/crm/Crm.ts"
import { dataverseClient, salesforceClient } from "../../src/crm/CrmAuth.ts"
import { checkVars, parseArgs, run, step, type Target } from "./common.ts"

export const VERIFY_PREFIX = "verify-"
const usage = "Usage: pnpm crm:verify salesforce|dataverse [--live] [--cleanup]"

const claimId = () =>
  `${VERIFY_PREFIX}${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomBytes(3).toString("hex")}`

const caseInput = (id: string): CaseInput => ({
  claimId: id,
  title: "[claim-intake verification] Warranty claim NW-0000-00000-0",
  description: "Written by pnpm crm:verify. Safe to delete (pnpm crm:verify <crm> --live --cleanup).",
  outcome: "approved",
  customerEmail: "verify@claim-intake.example",
  amount: 1,
  serialNumber: "NW-0000-00000-0",
  note: "crm:verify test document",
  attachment: {
    fileName: "verify.pdf",
    mediaType: "application/pdf",
    bytes: new TextEncoder().encode("%PDF-1.4\n% claim-intake crm:verify\n%%EOF\n")
  }
})

// Salesforce ------------------------------------------------------------------

const salesforce = Effect.gen(function* () {
  const http = yield* salesforceClient
  const soql = (q: string) =>
    http.get(`/query?q=${encodeURIComponent(q)}`).pipe(
      Effect.flatMap((r) => r.json),
      Effect.map((b) => b as { totalSize: number; records: ReadonlyArray<Record<string, string>> })
    )
  const del = (path: string) => HttpClientRequest.delete(path).pipe(http.execute)
  const documentsOf = (caseId: string) =>
    soql(`SELECT ContentDocumentId FROM ContentDocumentLink WHERE LinkedEntityId = '${caseId}'`).pipe(
      Effect.map((r) => r.records.map((x) => x.ContentDocumentId!))
    )
  const casesWithKey = (key: string) => soql(`SELECT Id FROM Case WHERE Calora_Claim_Id__c = '${key}'`)
  const verifyCases = soql(`SELECT Id FROM Case WHERE Calora_Claim_Id__c LIKE '${VERIFY_PREFIX}%'`)
  return {
    documentsOf,
    casesWithKey,
    verifyCases,
    deleteDocument: (id: string) => del(`/sobjects/ContentDocument/${id}`),
    deleteCase: (id: string) => del(`/sobjects/Case/${id}`)
  }
})

// Dataverse -------------------------------------------------------------------

const dataverse = Effect.gen(function* () {
  const { http, assertEnvironment } = yield* dataverseClient
  yield* assertEnvironment
  yield* Console.log("  ✔ DATAVERSE_ENV_NAME matches the connected organisation")
  const list = (path: string) =>
    http.get(path).pipe(
      Effect.flatMap((r) => r.json),
      Effect.map((b) => (b as { value: ReadonlyArray<Record<string, string>> }).value)
    )
  const del = (path: string) => HttpClientRequest.delete(path).pipe(http.execute)
  const casesWithKey = (key: string) =>
    list(`/incidents?$select=incidentid&$filter=cal_claimid eq '${key}'`).pipe(
      Effect.map((rows) => ({ totalSize: rows.length, records: rows.map((r) => ({ Id: r.incidentid! })) }))
    )
  const documentsOf = (incidentId: string) =>
    list(`/annotations?$select=annotationid&$filter=_objectid_value eq ${incidentId}`).pipe(
      Effect.map((rows) => rows.map((r) => r.annotationid!))
    )
  const verifyCases = list(`/incidents?$select=incidentid&$filter=startswith(cal_claimid,'${VERIFY_PREFIX}')`).pipe(
    Effect.map((rows) => ({ totalSize: rows.length, records: rows.map((r) => ({ Id: r.incidentid! })) }))
  )
  return {
    documentsOf,
    casesWithKey,
    verifyCases,
    deleteDocument: (id: string) => del(`/annotations(${id})`),
    // Notes on the incident are deleted with it.
    deleteCase: (id: string) => del(`/incidents(${id})`)
  }
})

// -----------------------------------------------------------------------------

export const program = (target: Target, cleanup: boolean) =>
  Effect.gen(function* () {
    yield* step(`Connecting to ${target}`)
    const api = yield* target === "salesforce" ? salesforce : dataverse

    if (cleanup) {
      yield* step(`Deleting cases whose claim id starts with "${VERIFY_PREFIX}"`)
      const cases = yield* api.verifyCases
      for (const c of cases.records) {
        // Salesforce keeps files after their case is deleted; delete them first.
        if (target === "salesforce") for (const d of yield* api.documentsOf(c.Id!)) yield* api.deleteDocument(d)
        yield* api.deleteCase(c.Id!)
      }
      yield* Console.log(`  deleted ${cases.records.length} case(s)`)
      return 0
    }

    const crm = yield* Crm
    let failures = 0
    const check = (ok: boolean, text: string) =>
      Effect.sync(() => {
        if (!ok) failures++
        console.log(`  ${ok ? "✔" : "✘"} ${text}`)
      })
    const id = claimId()
    const input = caseInput(id)
    yield* step(`Claim id ${id}`)

    const first = yield* crm.createCase(input)
    yield* check(first.created, `first createCase creates a case (${first.caseId})`)
    const second = yield* crm.createCase(input)
    yield* check(
      !second.created && second.caseId === first.caseId,
      "second createCase returns the same case, not a new one"
    )
    const cases = yield* api.casesWithKey(id)
    yield* check(cases.totalSize === 1, `exactly one case with this claim id (found ${cases.totalSize})`)
    const recordId = cases.records[0]?.Id
    if (!recordId) return failures
    const docs = yield* api.documentsOf(recordId)
    yield* check(docs.length === 1, `exactly one document on the case (found ${docs.length})`)

    yield* step("Crash between upsert and attachment: delete the document, run createCase again")
    for (const d of docs) yield* api.deleteDocument(d)
    const third = yield* crm.createCase(input)
    yield* check(!third.created && third.caseId === first.caseId, "still the same case")
    const after = yield* api.documentsOf(recordId)
    yield* check(after.length === 1, `the document is back, exactly once (found ${after.length})`)
    const finalCases = yield* api.casesWithKey(id)
    yield* check(finalCases.totalSize === 1, "still exactly one case")

    yield* Console.log(
      failures === 0
        ? `\n✔ ${target} adapter verified. Clean up with: pnpm crm:verify ${target} --live --cleanup`
        : `\n✘ ${failures} check(s) failed`
    )
    return failures
  })

if (import.meta.main) {
  const args = parseArgs(usage)
  const cleanup = args.flag("cleanup")
  console.log(
    `crm:verify ${args.target}${cleanup ? " --cleanup" : ""}${args.live ? " (live)" : " (dry run: nothing is written)"}\n`
  )
  checkVars(args.target)
  if (!args.live) {
    console.log(
      cleanup
        ? `\nWould delete every ${args.target} case whose claim id starts with "${VERIFY_PREFIX}", with its documents.`
        : `\nWould create one case for a claim id "${VERIFY_PREFIX}<date>-<random>", call createCase twice more (once after deleting its document) and check there is exactly one case with exactly one document.${args.target === "dataverse" ? " Checks DATAVERSE_ENV_NAME first." : ""}`
    )
    console.log("\nAdd --live to run it.")
  } else {
    const crmLayer = args.target === "salesforce" ? Crm.layerSalesforce : Crm.layerDataverse
    run(
      program(args.target, cleanup).pipe(
        Effect.flatMap((failed) => (failed > 0 ? Effect.die(new Error(`${failed} check(s) failed`)) : Effect.void)),
        Effect.provide(crmLayer.pipe(Layer.provideMerge(FetchHttpClient.layer)))
      ) as Effect.Effect<void, unknown, never>
    )
  }
}
