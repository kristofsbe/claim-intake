/**
 * `pnpm crm:setup salesforce|dataverse [--live]`: creates what the live CRM
 * adapters need. Every step checks first and only creates what's missing, so
 * it can run any number of times. Without `--live` it prints the plan.
 *
 * Salesforce (metadata as the admin alias `demo`, already connected with `sf`):
 *   1. deploy the Case fields and the permission set `Claim Intake API`
 *      (packages/server/crm/salesforce);
 *   2. assign it to the shared integration user (--integration-user, else
 *      SALESFORCE_INTEGRATION_USERNAME, else the one active user with the
 *      "Minimum Access - API Only Integrations" profile);
 *   3. check with the External Client App's token that the fields are visible.
 *
 * Dataverse (Web API as the `ai-demos-crm` application user, while it still
 * has System Customizer; after the DATAVERSE_ENV_NAME check). Runs after
 * support-triage's setup, which shares the publisher:
 *   1. publisher `calora` (prefix `cal`, option values 10000), only if missing;
 *   2. unmanaged solution `ClaimIntake`;
 *   3. columns cal_claimid, cal_outcome, cal_amount, cal_serialnumber on incident;
 *   4. alternate key cal_claimid_key (waits until the index is active);
 *   5. the account every claim case is linked to;
 *   6. security role `Claim Intake API` and its privileges, assigned to the
 *      application user.
 */
import { fileURLToPath } from "node:url"
import { Console, Effect } from "effect"
import { FetchHttpClient, HttpClientRequest } from "effect/http"
import { DATAVERSE_INTAKE_ACCOUNT } from "../../src/crm/Crm.ts"
import { dataverseClient, salesforceClient } from "../../src/crm/CrmAuth.ts"
import { checkVars, parseArgs, run, SF_ALIAS, sf, step } from "./common.ts"

const sfProject = fileURLToPath(new URL("../../crm/salesforce/", import.meta.url))
export const PERMISSION_SET = "Claim_Intake_API"
const SF_FIELDS = ["Calora_Claim_Id__c", "Calora_Outcome__c", "Calora_Amount__c", "Calora_Serial__c"]
/** Standard Case fields the adapter writes; the integration profile grants none, the permission set does. */
const SF_STANDARD_FIELDS = ["Subject", "Description", "Origin", "Status", "SuppliedEmail"]

export const PUBLISHER = { uniquename: "calora", friendlyname: "Calora (demo)", prefix: "cal", optionPrefix: 10000 }
export const SOLUTION = "ClaimIntake"
export const ROLE = "Claim Intake API"

type Column = {
  readonly logicalName: string
  readonly schemaName: string
  readonly label: string
  readonly kind: "string" | "decimal"
  readonly maxLength?: number
}
export const COLUMNS: ReadonlyArray<Column> = [
  { logicalName: "cal_claimid", schemaName: "cal_ClaimId", label: "Claim ID", kind: "string", maxLength: 100 },
  { logicalName: "cal_outcome", schemaName: "cal_Outcome", label: "Claim outcome", kind: "string", maxLength: 20 },
  { logicalName: "cal_amount", schemaName: "cal_Amount", label: "Claimed amount (EUR excl. VAT)", kind: "decimal" },
  {
    logicalName: "cal_serialnumber",
    schemaName: "cal_SerialNumber",
    label: "Serial number",
    kind: "string",
    maxLength: 100
  }
]
export const ALTERNATE_KEY = "cal_claimid_key"

/** Privilege name → depth. Delete is only for `pnpm crm:verify --cleanup`. */
export const PRIVILEGES: Record<string, "Basic" | "Local" | "Global"> = {
  prvCreateIncident: "Local",
  prvReadIncident: "Local",
  prvWriteIncident: "Local",
  prvAppendIncident: "Local",
  prvAppendToIncident: "Local",
  prvDeleteIncident: "Local",
  prvCreateNote: "Local",
  prvReadNote: "Local",
  prvAppendNote: "Local",
  prvDeleteNote: "Local",
  prvReadAccount: "Global",
  prvAppendToAccount: "Global",
  prvAppendToNote: "Local",
  // Creating a note starts system jobs owned by the note's owner; Dataverse checks the owner
  // may use them (prvReadAsyncOperation was found by the first least-privilege crm:verify,
  // the other two are what Basic User and Customer Service Representative also grant).
  prvReadAsyncOperation: "Local",
  prvAppendToAsyncOperation: "Basic",
  prvWriteAsyncOperation: "Basic"
}

const usage = "Usage: pnpm crm:setup salesforce|dataverse [--live] [--integration-user <username>]"

const plan = {
  salesforce: [
    `sf project deploy start (alias ${SF_ALIAS}): Case fields ${SF_FIELDS.join(", ")} and permission set ${PERMISSION_SET}`,
    `assign ${PERMISSION_SET} to the integration user (unless already assigned)`,
    "fetch a client-credentials token and check the fields are visible to the integration user"
  ],
  dataverse: [
    "check that the organisation's name equals DATAVERSE_ENV_NAME",
    `publisher ${PUBLISHER.uniquename} (prefix ${PUBLISHER.prefix}, option values ${PUBLISHER.optionPrefix}) if missing`,
    `solution ${SOLUTION} if missing`,
    `incident columns ${COLUMNS.map((c) => c.logicalName).join(", ")} if missing`,
    `alternate key ${ALTERNATE_KEY} if missing, then wait until it is active`,
    `account "${DATAVERSE_INTAKE_ACCOUNT}" if missing`,
    `security role "${ROLE}" with ${Object.keys(PRIVILEGES).length} privileges, assigned to the application user`
  ]
}

// Salesforce ------------------------------------------------------------------

const setupSalesforce = (integrationUser: string | undefined) =>
  Effect.gen(function* () {
    yield* step(`Deploying fields and permission set to ${SF_ALIAS}`)
    const deploy = sf(
      ["project", "deploy", "start", "--source-dir", "force-app", "--target-org", SF_ALIAS, "--wait", "10"],
      sfProject
    ) as {
      files?: ReadonlyArray<{ fullName: string; state: string }>
    }
    for (const f of deploy.files ?? []) yield* Console.log(`  ${f.state.padEnd(10)} ${f.fullName}`)

    yield* step("Finding the integration user")
    const username =
      integrationUser ??
      (() => {
        const users = (
          sf([
            "data",
            "query",
            "--target-org",
            SF_ALIAS,
            "--query",
            "SELECT Username FROM User WHERE IsActive = true AND Profile.Name = 'Minimum Access - API Only Integrations'"
          ]) as { records: ReadonlyArray<{ Username: string }> }
        ).records
        if (users.length !== 1)
          throw new Error(
            `Expected one active integration user, found ${users.length}${users.length ? `: ${users.map((u) => u.Username).join(", ")}` : ""}. Pass --integration-user <username>.`
          )
        return users[0]!.Username
      })()
    yield* Console.log(`  found (${username.replace(/^(.{3}).*@/, "$1…@")})`)

    const assigned = (
      sf([
        "data",
        "query",
        "--target-org",
        SF_ALIAS,
        "--query",
        `SELECT Id FROM PermissionSetAssignment WHERE PermissionSet.Name = '${PERMISSION_SET}' AND Assignee.Username = '${username.replace(/'/g, "\\'")}'`
      ]) as { records: ReadonlyArray<unknown> }
    ).records.length
    if (assigned) yield* Console.log(`  ${PERMISSION_SET} already assigned`)
    else {
      sf(["org", "assign", "permset", "--name", PERMISSION_SET, "--on-behalf-of", username, "--target-org", SF_ALIAS])
      yield* Console.log(`  assigned ${PERMISSION_SET}`)
    }

    yield* step("Checking the External Client App sees the fields")
    const http = yield* salesforceClient
    const describe = (yield* (yield* http.get("/sobjects/Case/describe")).json) as {
      fields: ReadonlyArray<{ name: string }>
    }
    const missing = [...SF_FIELDS, ...SF_STANDARD_FIELDS].filter((f) => !describe.fields.some((x) => x.name === f))
    if (missing.length)
      return yield* Effect.die(new Error(`Not visible to the integration user: ${missing.join(", ")}`))
    yield* Console.log("  ✔ all fields visible. Next: pnpm crm:verify salesforce --live")
  })

// Dataverse -------------------------------------------------------------------

const label = (text: string, languageCode: number) => ({
  "@odata.type": "Microsoft.Dynamics.CRM.Label",
  LocalizedLabels: [{ "@odata.type": "Microsoft.Dynamics.CRM.LocalizedLabel", Label: text, LanguageCode: languageCode }]
})

const quote = (s: string) => s.replace(/'/g, "''")

const setupDataverse = Effect.gen(function* () {
  const { http, assertEnvironment, url } = yield* dataverseClient
  type Row = Record<string, unknown>
  /** The rows of an OData collection. */
  const list = <T = Row>(path: string) =>
    http.get(path).pipe(
      Effect.flatMap((r) => r.json),
      Effect.map((body) => (body as { value: ReadonlyArray<T> }).value)
    )
  const post = <T = Row>(path: string, body: unknown, headers: Record<string, string> = {}) =>
    HttpClientRequest.post(path).pipe(
      HttpClientRequest.setHeaders({ Prefer: "return=representation", ...headers }),
      HttpClientRequest.bodyJsonUnsafe(body),
      http.execute,
      Effect.flatMap((r) => (r.status === 204 ? Effect.succeed({}) : r.json)),
      Effect.map((b) => b as T)
    )
  const exists = (path: string) =>
    http.get(path).pipe(
      Effect.as(true),
      Effect.catchTag("HttpClientError", (e) => (e.response?.status === 404 ? Effect.succeed(false) : Effect.fail(e)))
    )
  const inSolution = { "MSCRM.SolutionUniqueName": SOLUTION }

  yield* step("Checking the environment")
  yield* assertEnvironment
  yield* Console.log("  ✔ DATAVERSE_ENV_NAME matches")
  const [org] = yield* list<{ languagecode: number }>("/organizations?$select=languagecode")
  const lang = org?.languagecode ?? 1033

  yield* step(`Publisher ${PUBLISHER.uniquename}`)
  const publishers = yield* list<{ publisherid: string; customizationprefix: string }>(
    `/publishers?$select=publisherid,customizationprefix&$filter=uniquename eq '${PUBLISHER.uniquename}'`
  )
  let publisherId: string
  if (publishers[0]) {
    if (publishers[0].customizationprefix !== PUBLISHER.prefix)
      return yield* Effect.die(
        new Error(
          `Publisher ${PUBLISHER.uniquename} exists with prefix ${publishers[0].customizationprefix}, expected ${PUBLISHER.prefix}`
        )
      )
    publisherId = publishers[0].publisherid
    yield* Console.log("  exists (created by support-triage or an earlier run)")
  } else {
    // Never a second publisher with the shared prefix, whatever its unique name.
    const samePrefix = yield* list<{ uniquename: string }>(
      `/publishers?$select=uniquename&$filter=customizationprefix eq '${PUBLISHER.prefix}'`
    )
    if (samePrefix.length)
      return yield* Effect.die(
        new Error(
          `Publisher ${samePrefix[0]!.uniquename} already uses prefix ${PUBLISHER.prefix}; expected unique name ${PUBLISHER.uniquename}. Not creating another.`
        )
      )
    const created = yield* post<{ publisherid: string }>("/publishers", {
      uniquename: PUBLISHER.uniquename,
      friendlyname: PUBLISHER.friendlyname,
      customizationprefix: PUBLISHER.prefix,
      customizationoptionvalueprefix: PUBLISHER.optionPrefix
    })
    publisherId = created.publisherid
    yield* Console.log("  created")
  }

  yield* step(`Solution ${SOLUTION}`)
  const solutions = yield* list(`/solutions?$select=solutionid&$filter=uniquename eq '${SOLUTION}'`)
  if (solutions.length) yield* Console.log("  exists")
  else {
    yield* post("/solutions", {
      uniquename: SOLUTION,
      friendlyname: "Claim intake",
      version: "1.0.0.0",
      description: "claim-intake: warranty claim cases",
      "publisherid@odata.bind": `/publishers(${publisherId})`
    })
    yield* Console.log("  created")
  }

  yield* step("Columns on incident")
  let schemaChanged = false
  for (const c of COLUMNS) {
    if (
      yield* exists(
        `/EntityDefinitions(LogicalName='incident')/Attributes(LogicalName='${c.logicalName}')?$select=LogicalName`
      )
    ) {
      yield* Console.log(`  ${c.logicalName} exists`)
      continue
    }
    const common = {
      SchemaName: c.schemaName,
      DisplayName: label(c.label, lang),
      RequiredLevel: {
        Value: "None",
        CanBeChanged: true,
        ManagedPropertyLogicalName: "canmodifyrequirementlevelsettings"
      }
    }
    const body =
      c.kind === "string"
        ? {
            "@odata.type": "Microsoft.Dynamics.CRM.StringAttributeMetadata",
            ...common,
            MaxLength: c.maxLength,
            FormatName: { Value: "Text" }
          }
        : {
            "@odata.type": "Microsoft.Dynamics.CRM.DecimalAttributeMetadata",
            ...common,
            Precision: 2,
            MinValue: 0,
            MaxValue: 100000000000
          }
    yield* post("/EntityDefinitions(LogicalName='incident')/Attributes", body, inSolution)
    yield* Console.log(`  ${c.logicalName} created`)
    schemaChanged = true
  }

  yield* step(`Alternate key ${ALTERNATE_KEY}`)
  const keyStatus = list<{ EntityKeyIndexStatus: string }>(
    `/EntityDefinitions(LogicalName='incident')/Keys?$select=LogicalName,EntityKeyIndexStatus&$filter=LogicalName eq '${ALTERNATE_KEY}'`
  ).pipe(Effect.map((rows) => rows[0]?.EntityKeyIndexStatus ?? null))
  if ((yield* keyStatus) === null) {
    schemaChanged = true
    yield* post(
      "/EntityDefinitions(LogicalName='incident')/Keys",
      { SchemaName: ALTERNATE_KEY, KeyAttributes: ["cal_claimid"], DisplayName: label("Claim ID key", lang) },
      inSolution
    )
    yield* Console.log("  created")
  }
  // Dataverse builds the index in the background; this usually takes a minute or two.
  let status = yield* keyStatus
  for (let i = 0; i < 90 && status !== "Active" && status !== "Failed"; i++) {
    yield* Console.log(`  index ${status ?? "not visible yet"}…`)
    yield* Effect.sleep("10 seconds")
    status = yield* keyStatus
  }
  if (status !== "Active") return yield* Effect.die(new Error(`Alternate key index is ${status}`))

  // Only after a change: publishing collides with another demo's publish running in the same environment.
  if (schemaChanged) {
    yield* post("/PublishXml", {
      ParameterXml: "<importexportxml><entities><entity>incident</entity></entities></importexportxml>"
    })
    yield* Console.log("  published incident")
  }

  yield* step(`Account "${DATAVERSE_INTAKE_ACCOUNT}"`)
  const accounts = yield* list(`/accounts?$select=accountid&$filter=name eq '${quote(DATAVERSE_INTAKE_ACCOUNT)}'`)
  if (accounts.length) yield* Console.log("  exists")
  else {
    yield* post("/accounts", {
      name: DATAVERSE_INTAKE_ACCOUNT,
      description: "claim-intake: every warranty claim case is linked here."
    })
    yield* Console.log("  created")
  }

  yield* step(`Security role "${ROLE}"`)
  const [bu] = yield* list<{ businessunitid: string }>(
    "/businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value eq null"
  )
  const rootBu = bu!.businessunitid
  const roles = yield* list<{ roleid: string }>(
    `/roles?$select=roleid&$filter=name eq '${quote(ROLE)}' and _businessunitid_value eq ${rootBu}`
  )
  const roleId =
    roles[0]?.roleid ??
    (yield* post<{ roleid: string }>("/roles", {
      name: ROLE,
      "businessunitid@odata.bind": `/businessunits(${rootBu})`
    }).pipe(
      // System Customizer may not create security roles (prvCreateRole). Everything before
      // this step is done; the role needs a role that may, for one rerun.
      Effect.catchTag("HttpClientError", (e) =>
        e.response?.status === 403
          ? Effect.die(
              new Error(
                `The application user may not create security roles. Give ai-demos-crm the System Administrator role for a moment (Power Platform admin center → the environment → Settings → Users + permissions → Application users → ai-demos-crm → Edit security roles), rerun pnpm crm:setup dataverse --live, then remove System Administrator again.`
              )
            )
          : Effect.fail(e)
      )
    )).roleid
  yield* Console.log(roles[0] ? "  exists" : "  created")
  const names = Object.keys(PRIVILEGES)
  const privileges = yield* list<{ privilegeid: string; name: string }>(
    `/privileges?$select=privilegeid,name&$filter=${names.map((n) => `name eq '${n}'`).join(" or ")}`
  )
  const unknown = names.filter((n) => !privileges.some((p) => p.name === n))
  if (unknown.length) yield* Console.log(`  ! not found in this environment: ${unknown.join(", ")}`)
  // Adding a privilege the role already has just sets its depth, so this is idempotent.
  yield* post(`/roles(${roleId})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, {
    Privileges: privileges.map((p) => ({
      PrivilegeId: p.privilegeid,
      BusinessUnitId: rootBu,
      Depth: PRIVILEGES[p.name]
    }))
  })
  yield* Console.log(`  ${privileges.length} privileges set`)

  const clientId = process.env.DATAVERSE_CLIENT_ID!
  const [appUser] = yield* list<{ systemuserid: string }>(
    `/systemusers?$select=systemuserid&$filter=applicationid eq ${clientId}`
  )
  if (!appUser) return yield* Effect.die(new Error("No application user for DATAVERSE_CLIENT_ID in this environment"))
  const hasRole = (yield* list(
    `/systemusers(${appUser.systemuserid})/systemuserroles_association?$select=roleid&$filter=roleid eq ${roleId}`
  )).length
  if (hasRole) yield* Console.log("  already assigned to the application user")
  else {
    yield* post(`/systemusers(${appUser.systemuserid})/systemuserroles_association/$ref`, {
      "@odata.id": `${url}/api/data/v9.2/roles(${roleId})`
    }).pipe(
      Effect.tap(() => Console.log("  assigned to the application user")),
      Effect.catchTag("HttpClientError", () =>
        Console.log(
          `  ! couldn't assign it (System Customizer may not be allowed to): assign "${ROLE}" to ai-demos-crm in the Power Platform admin center`
        )
      )
    )
  }
  yield* Console.log(
    `\n✔ Done. Next: pnpm crm:verify dataverse --live; then remove System Customizer from ai-demos-crm and run it again.`
  )
})

// -----------------------------------------------------------------------------

if (import.meta.main) {
  const args = parseArgs(usage)
  console.log(`crm:setup ${args.target}${args.live ? " (live)" : " (dry run: nothing is written)"}\n`)
  checkVars(args.target)
  console.log(`\nPlan:\n${plan[args.target].map((p, i) => `  ${i + 1}. ${p}`).join("\n")}`)
  if (!args.live) {
    console.log("\nAdd --live to run it.")
  } else {
    const program =
      args.target === "salesforce"
        ? setupSalesforce(args.value("integration-user") ?? process.env.SALESFORCE_INTEGRATION_USERNAME)
        : setupDataverse
    run(program.pipe(Effect.provide(FetchHttpClient.layer)) as Effect.Effect<void, unknown, never>)
  }
}
