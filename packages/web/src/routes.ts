import { ClaimId, ClaimState } from "@claim-intake/domain"
import { Schema } from "effect"
import { Route } from "effect/ui"

/**
 * The app's routes. The list's state filter and the evals page's selected
 * strategy live in the URL, so a reload or a shared link shows the same view.
 */
export const AppRoute = Route.union({
  Claims: Route.make("/", { search: { state: Schema.optional(ClaimState) } }),
  Upload: Route.make("/upload"),
  Evals: Route.make("/evals", { search: { strategy: Schema.optional(Schema.String) } }),
  Claim: Route.make("/claims/:id", { params: { id: ClaimId } }),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type
