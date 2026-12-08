import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../ClaimsClient.ts"

/** `GET /v1/ground-truth`: every dataset document and the eval runs to compare against. */
export class ListGroundTruth extends UiHttpApi.QueryService<ListGroundTruth>()("groundTruth/ListGroundTruth", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "groundTruth",
  endpoint: "list",
  staleTime: "30 seconds"
}) {}
