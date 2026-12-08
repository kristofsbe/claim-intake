import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `GET /health`: version, LLM mode and whether demo mode ("Play demo") is on. */
export class GetHealth extends UiHttpApi.QueryService<GetHealth>()("system/GetHealth", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "system",
  endpoint: "health",
  staleTime: "1 minute"
}) {}
