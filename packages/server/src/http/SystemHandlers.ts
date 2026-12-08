import { ClaimsApi } from "@claim-intake/domain/Api"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"

export const SystemHandlers = HttpApiBuilder.group(ClaimsApi, "system", (handlers) =>
  handlers.handle("health", () => Effect.succeed({ status: "ok" as const, version: "0.1.0" }))
)
