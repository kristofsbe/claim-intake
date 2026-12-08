import { ClaimsApi, demoUsers } from "@claim-intake/domain"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"

export const SystemHandlers = HttpApiBuilder.group(ClaimsApi, "system", (handlers) =>
  handlers
    .handle("health", () => Effect.succeed({ status: "ok" as const, version: "0.1.0", llmMode: "fake", demoMode: true }))
    .handle("users", () => Effect.succeed(demoUsers))
)
