import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `GET /v1/claims?state=…`, polled while a list is on screen. */
export class ListClaims extends UiHttpApi.QueryService<ListClaims>()("claims/ListClaims", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "list",
  staleTime: "2 seconds",
  refetchInterval: "4 seconds"
}) {}
