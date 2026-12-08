import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `GET /v1/claims/:id`. Polls so workflow progress shows up on its own. */
export class GetClaim extends UiHttpApi.QueryService<GetClaim>()("claims/GetClaim", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "get",
  staleTime: "2 seconds",
  refetchInterval: "5 seconds"
}) {}
