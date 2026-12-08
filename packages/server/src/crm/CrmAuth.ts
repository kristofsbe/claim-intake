/**
 * Authenticated HTTP clients for the live CRMs, shared by the adapters and
 * the `crm:setup` / `crm:verify` scripts. Both use the OAuth client
 * credentials flow; tokens are cached for 50 minutes (a failed fetch isn't).
 *
 * - Salesforce: the External Client App `ai-demos`, which runs as one shared
 *   integration user. `SALESFORCE_INSTANCE_URL`, `SALESFORCE_CLIENT_ID`,
 *   `SALESFORCE_CLIENT_SECRET`.
 * - Dataverse: the Entra app `ai-demos-crm` with an application user in the
 *   trial environment. `DATAVERSE_URL`, `DATAVERSE_ENV_NAME`,
 *   `DATAVERSE_TENANT_ID`, `DATAVERSE_CLIENT_ID`, `DATAVERSE_CLIENT_SECRET`.
 *   `assertEnvironment` refuses to go on unless the connected organisation's
 *   name equals `DATAVERSE_ENV_NAME`, so nothing runs against another
 *   environment in the same tenant by mistake.
 *
 * Values live in ~/.config/ai-demos/.env, never in the repo.
 */
import { Config, Effect, Exit, Redacted, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

export const SALESFORCE_API = "v62.0"
export const DATAVERSE_API = "v9.2"

const TokenResponse = Schema.Struct({ access_token: Schema.String })

const trimSlash = (url: string) => url.replace(/\/+$/, "")

/** Cache a token fetch for 50 minutes; a failure is retried on the next call. */
const cachedToken = <E, R>(fetch: Effect.Effect<string, E, R>) =>
  Effect.cachedWithTTL(fetch, (exit: Exit.Exit<string, E>) => (Exit.isSuccess(exit) ? "50 minutes" : 0))

const fetchToken = (http: HttpClient.HttpClient, url: string, params: Record<string, string>) =>
  HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyUrlParams(params),
    HttpClientRequest.acceptJson,
    http.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(TokenResponse)),
    Effect.map((r) => r.access_token)
  )

export const SalesforceConfig = Config.all({
  instanceUrl: Config.String("SALESFORCE_INSTANCE_URL").pipe(Config.map(trimSlash)),
  clientId: Config.String("SALESFORCE_CLIENT_ID"),
  clientSecret: Config.Redacted("SALESFORCE_CLIENT_SECRET")
})

/** HttpClient for `{instance}/services/data/v62.0`, with a client-credentials token. */
export const salesforceClient = Effect.gen(function* () {
  const c = yield* SalesforceConfig
  const base = yield* HttpClient.HttpClient
  const token = yield* cachedToken(
    fetchToken(base, `${c.instanceUrl}/services/oauth2/token`, {
      grant_type: "client_credentials",
      client_id: c.clientId,
      client_secret: Redacted.value(c.clientSecret)
    })
  )
  return base.pipe(
    HttpClient.mapRequestEffect((r) =>
      token.pipe(
        Effect.map((t) =>
          r.pipe(
            HttpClientRequest.prependUrl(`${c.instanceUrl}/services/data/${SALESFORCE_API}`),
            HttpClientRequest.bearerToken(t),
            HttpClientRequest.acceptJson
          )
        )
      )
    ),
    HttpClient.filterStatusOk
  )
})

export const DataverseConfig = Config.all({
  url: Config.String("DATAVERSE_URL").pipe(Config.map(trimSlash)),
  envName: Config.String("DATAVERSE_ENV_NAME"),
  tenantId: Config.String("DATAVERSE_TENANT_ID"),
  clientId: Config.String("DATAVERSE_CLIENT_ID"),
  clientSecret: Config.Redacted("DATAVERSE_CLIENT_SECRET")
})

export class WrongEnvironment extends Schema.TaggedError<WrongEnvironment>()("WrongEnvironment", {
  message: Schema.String
}) {}

const CurrentOrganization = Schema.Struct({
  Detail: Schema.Struct({ FriendlyName: Schema.String, UniqueName: Schema.String })
})

/** HttpClient for `{env}/api/data/v9.2`, with a client-credentials token, plus the environment check. */
export const dataverseClient = Effect.gen(function* () {
  const c = yield* DataverseConfig
  const base = yield* HttpClient.HttpClient
  const token = yield* cachedToken(
    fetchToken(base, `https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
      grant_type: "client_credentials",
      client_id: c.clientId,
      client_secret: Redacted.value(c.clientSecret),
      scope: `${c.url}/.default`
    })
  )
  const http = base.pipe(
    HttpClient.mapRequestEffect((r) =>
      token.pipe(
        Effect.map((t) =>
          r.pipe(
            HttpClientRequest.prependUrl(`${c.url}/api/data/${DATAVERSE_API}`),
            HttpClientRequest.bearerToken(t),
            HttpClientRequest.setHeaders({
              "OData-Version": "4.0",
              "OData-MaxVersion": "4.0",
              Accept: "application/json"
            })
          )
        )
      )
    ),
    HttpClient.filterStatusOk
  )
  /** Fails with `WrongEnvironment` unless the organisation's display name is `DATAVERSE_ENV_NAME`. Checked once. */
  const assertEnvironment = yield* Effect.cached(
    http
      .get("/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType'Default'")
      .pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(CurrentOrganization)),
        Effect.flatMap(({ Detail }) =>
          Detail.FriendlyName.trim() === c.envName.trim()
            ? Effect.void
            : Effect.fail(
                new WrongEnvironment({
                  message: `Connected to "${Detail.FriendlyName}" (${Detail.UniqueName}), but DATAVERSE_ENV_NAME is "${c.envName}". Refusing to write.`
                })
              )
        )
      )
  )
  return { http, assertEnvironment, url: c.url }
})
