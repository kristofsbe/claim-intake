/**
 * The review Commands, derived from the `ClaimsApi` endpoints. Each returns
 * the updated `ClaimDetail`, which goes straight into that claim's `GetClaim`
 * cache entry (no refetch), and makes the list stale.
 */
import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { GetClaim } from "../queries/GetClaim.ts"
import { ListClaims } from "../queries/ListClaims.ts"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `POST /v1/claims/:id/decision`: approve, reject or request information. */
export class DecideClaim extends UiHttpApi.CommandService<DecideClaim>()("claims/DecideClaim", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "decide",
  writes: (claim, { params }) => [GetClaim.set({ params }, claim)],
  invalidates: () => [ListClaims]
}) {}

/** `POST /v1/claims/:id/fields`: correct one field; the server re-locates it and re-runs the rules. */
export class CorrectField extends UiHttpApi.CommandService<CorrectField>()("claims/CorrectField", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "correct",
  writes: (claim, { params }) => [GetClaim.set({ params }, claim)],
  invalidates: () => [ListClaims]
}) {}

/** `POST /v1/claims/:id/revalidate`: re-run the rules and the decision. */
export class RevalidateClaim extends UiHttpApi.CommandService<RevalidateClaim>()("claims/RevalidateClaim", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "revalidate",
  writes: (claim, { params }) => [GetClaim.set({ params }, claim)],
  invalidates: () => [ListClaims]
}) {}

/** `POST /v1/demo/play`: queue the demo documents. */
export class PlayDemo extends UiHttpApi.CommandService<PlayDemo>()("demo/PlayDemo", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "demo",
  endpoint: "play",
  invalidates: () => [ListClaims]
}) {}
