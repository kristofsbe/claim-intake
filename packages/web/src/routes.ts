import { ClaimId, ClaimState } from "@claim-intake/domain"
import { Schema } from "effect"
import { Route } from "effect/ui"

/**
 * The app's routes. The list's state filter lives in the URL, so a reload or a
 * shared link shows the same list.
 */
export const AppRoute = Route.union({
  Claims: Route.make("/", { search: { state: Schema.optional(ClaimState) } }),
  Claim: Route.make("/claims/:id", { params: { id: ClaimId } }),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type
