import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `GET /v1/evals`: the latest report per strategy plus the OCR box report. */
export class ListEvals extends UiHttpApi.QueryService<ListEvals>()("evals/ListEvals", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "evals",
  endpoint: "list",
  staleTime: "30 seconds"
}) {}
