import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `GET /v1/ground-truth/:id`: the truth, its review history, pages and what each eval run produced. */
export class GetGroundTruth extends UiHttpApi.QueryService<GetGroundTruth>()("groundTruth/GetGroundTruth", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "groundTruth",
  endpoint: "get",
  staleTime: "30 seconds"
}) {}
