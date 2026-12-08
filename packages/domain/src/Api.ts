/**
 * The HTTP contract, shared by the server (implementation), the web app
 * (derived client) and the tests. No code generation: the client is derived
 * from this definition at compile time.
 */
import { Schema } from "effect"
import { Multipart } from "effect/http"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import {
  ActionNotAllowed,
  ClaimDetail,
  ClaimId,
  ClaimNotFound,
  ClaimState,
  ClaimSummary,
  DemoUser,
  InvalidUpload,
  ReviewAction,
  UserId
} from "./Claim.ts"
import { EvalReport } from "./EvalReport.ts"
import { GroundTruthGroup } from "./GroundTruthReview.ts"

export const Health = Schema.Struct({
  status: Schema.Literal("ok"),
  version: Schema.String,
  llmMode: Schema.String,
  demoMode: Schema.Boolean,
  /** Ground-truth editing endpoints enabled (LABEL_EDITING=true, development only). */
  labelEditing: Schema.Boolean
})
export type Health = typeof Health.Type

export class SystemApi extends HttpApiGroup.make("system", { topLevel: true })
  .add(HttpApiEndpoint.get("health", "/health", { success: Health }))
  .add(HttpApiEndpoint.get("users", "/v1/users", { success: Schema.Array(DemoUser) })) {}

export const UploadResult = Schema.Struct({
  id: ClaimId,
  /** True when a file with the same SHA-256 was already submitted. */
  duplicate: Schema.Boolean
})
export type UploadResult = typeof UploadResult.Type

export const CorrectField = Schema.Struct({
  actor: UserId,
  path: Schema.String,
  value: Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))
})

export const DecideRequest = Schema.Struct({
  actor: UserId,
  action: ReviewAction,
  /** Required for reject and request_info. */
  reason: Schema.NullOr(Schema.String)
})
export type DecideRequest = typeof DecideRequest.Type

export class ClaimsGroup extends HttpApiGroup.make("claims")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: { state: Schema.optional(ClaimState) },
      success: Schema.Array(ClaimSummary)
    }),
    HttpApiEndpoint.get("get", "/:id", {
      params: { id: ClaimId },
      success: ClaimDetail,
      error: ClaimNotFound
    }),
    HttpApiEndpoint.post("upload", "/", {
      payload: Schema.Struct({ file: Multipart.SingleFileSchema }).pipe(
        HttpApiSchema.asMultipart({ maxFileSize: 10 * 1024 * 1024 })
      ),
      success: UploadResult,
      error: InvalidUpload
    }),
    HttpApiEndpoint.post("correct", "/:id/fields", {
      params: { id: ClaimId },
      payload: CorrectField,
      success: ClaimDetail,
      error: [ClaimNotFound, ActionNotAllowed]
    }),
    HttpApiEndpoint.post("revalidate", "/:id/revalidate", {
      params: { id: ClaimId },
      payload: Schema.Struct({ actor: UserId }),
      success: ClaimDetail,
      error: [ClaimNotFound, ActionNotAllowed]
    }),
    HttpApiEndpoint.post("decide", "/:id/decision", {
      params: { id: ClaimId },
      payload: DecideRequest,
      success: ClaimDetail,
      error: [ClaimNotFound, ActionNotAllowed]
    })
  )
  .prefix("/v1/claims") {}

export class EvalsGroup extends HttpApiGroup.make("evals").add(
  HttpApiEndpoint.get("list", "/v1/evals", { success: Schema.Array(EvalReport) })
) {}

export const PlayDemoResult = Schema.Struct({ queued: Schema.Int })

export class DemoGroup extends HttpApiGroup.make("demo").add(
  HttpApiEndpoint.post("play", "/v1/demo/play", { success: PlayDemoResult, error: ActionNotAllowed })
) {}

export class ClaimsApi extends HttpApi.make("claim-intake")
  .add(SystemApi)
  .add(ClaimsGroup)
  .add(EvalsGroup)
  .add(DemoGroup)
  .add(GroundTruthGroup)
  .annotateMerge(OpenApi.annotations({ title: "Calora claim intake API" })) {}

/** Page images are served outside the typed API, as plain PNG routes. */
export const pageImagePath = (id: string, page: number) => `/v1/claims/${encodeURIComponent(id)}/pages/${page}.png`
