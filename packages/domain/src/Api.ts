import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"

export const Health = Schema.Struct({
  status: Schema.Literal("ok"),
  version: Schema.String
})

export class SystemApi extends HttpApiGroup.make("system", { topLevel: true }).add(
  HttpApiEndpoint.get("health", "/health", { success: Health })
) {}

export class ClaimsApi extends HttpApi.make("claim-intake")
  .add(SystemApi)
  .annotateMerge(OpenApi.annotations({ title: "Calora claim intake API" })) {}
