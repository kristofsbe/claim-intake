import { type ClaimState, ClaimsApi } from "@claim-intake/domain"
import { AsyncResult } from "effect/reactivity"
import { UiHttpApi } from "effect/ui"
import { ClaimsClient } from "../services/ClaimsClient.ts"

const processing: ReadonlySet<ClaimState> = new Set([
  "received",
  "preparing",
  "classifying",
  "extracting",
  "validating",
  "finalising"
])

/**
 * `GET /v1/claims/:id`. Polls every second while the workflow is running, so
 * progress shows live on the upload page and the review screen, then every
 * five seconds (reminders, escalations, other reviewers).
 */
export class GetClaim extends UiHttpApi.QueryService<GetClaim>()("claims/GetClaim", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "get",
  staleTime: "1 second",
  refetchInterval: (result) =>
    AsyncResult.isSuccess(result) && processing.has(result.value.summary.state) ? "1 second" : "5 seconds"
}) {}
