import { createServer } from "node:http"
import { ClaimsApi } from "@claim-intake/domain/Api"
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { SystemHandlers } from "./http/SystemHandlers.ts"

const ApiRoutes = HttpApiBuilder.layer(ClaimsApi, { openapiPath: "/openapi.json" }).pipe(Layer.provide(SystemHandlers))

const Server = HttpRouter.serve(ApiRoutes).pipe(Layer.provide(NodeHttpServer.layer(createServer, { port: 8200 })))

Layer.launch(Server).pipe(NodeRuntime.runMain)
