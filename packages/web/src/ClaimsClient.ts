import { ClaimsApi } from "@claim-intake/domain"
import { Context, Layer } from "effect"
import { HttpApiClient } from "effect/http-api"

/**
 * The typed client derived from the shared `ClaimsApi` contract. Every query
 * and Command reaches the API through it; it needs only an `HttpClient`,
 * which the entry module provides (`FetchHttpClient` in the browser).
 *
 * Requests use relative URLs (`/v1/...`): the server serves the built app
 * itself, and in development Vite proxies them to the API.
 */
export class ClaimsClient extends Context.Service<ClaimsClient, HttpApiClient.ForApi<typeof ClaimsApi>>()(
  "web/ClaimsClient"
) {
  static readonly layer = Layer.effect(ClaimsClient, HttpApiClient.make(ClaimsApi))
}
