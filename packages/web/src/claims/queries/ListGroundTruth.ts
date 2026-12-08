import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `GET /v1/ground-truth`: every dataset document with its review state. */
export class ListGroundTruth extends UiHttpApi.QueryService<ListGroundTruth>()("groundTruth/ListGroundTruth", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "groundTruth",
  endpoint: "list",
  staleTime: "5 seconds"
}) {}
