import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `GET /v1/users`: the demo users for the "acting as" switcher. */
export class ListUsers extends UiHttpApi.QueryService<ListUsers>()("system/ListUsers", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "system",
  endpoint: "users",
  staleTime: "10 minutes"
}) {}
