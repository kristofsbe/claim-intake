import { type ClaimState, ClaimsApi } from "@claim-intake/domain"
import { Option } from "effect"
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
 * progress shows live on the upload page and the review screen (including
 * `finalising` right after a decision, until the workflow opens the next wait
 * or closes the claim), then every five seconds (reminders, escalations, other
 * reviewers). A failed re-fetch keeps the pace of the last claim received.
 */
export class GetClaim extends UiHttpApi.QueryService<GetClaim>()("claims/GetClaim", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "claims",
  endpoint: "get",
  staleTime: "1 second",
  refetchInterval: (result) =>
    Option.exists(AsyncResult.value(result), (claim) => processing.has(claim.summary.state)) ? "1 second" : "5 seconds"
}) {}
