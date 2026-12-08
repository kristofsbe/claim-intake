import { ClaimId, ClaimState, DocumentType } from "@claim-intake/domain"
import { Schema } from "effect"
import { Route } from "effect/ui"

/**
 * The app's routes. The list's state filter, the evals page's selected
 * strategy, the ground-truth filters and the compared eval run live in the
 * URL, so a reload or a shared link shows the same view.
 */
export const AppRoute = Route.union({
  Claims: Route.make("/", { search: { state: Schema.optional(ClaimState) } }),
  Upload: Route.make("/upload"),
  Evals: Route.make("/evals", { search: { strategy: Schema.optional(Schema.String) } }),
  Claim: Route.make("/claims/:id", { params: { id: ClaimId } }),
  GroundTruth: Route.make("/ground-truth", {
    search: {
      status: Schema.optional(Schema.Literals(["unreviewed", "reviewed"])),
      type: Schema.optional(DocumentType),
      degraded: Schema.optional(Schema.Literals(["yes", "no"]))
    }
  }),
  GroundTruthDocument: Route.make("/ground-truth/:id", {
    params: { id: Schema.String },
    /** The comparison's `source`, or "none"; absent means the default (the OCR report). */
    search: { compare: Schema.optional(Schema.String) }
  }),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type
