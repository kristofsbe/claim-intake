/**
 * Layer wiring for the API server. Services are composed bottom-up:
 * config → Postgres (migrated) → cluster/workflow engine on the same pool →
 * domain services → workflow registration → HTTP.
 */

import { createServer } from "node:http"
import { ClaimsApi } from "@claim-intake/domain"
import { NodeCrypto, NodeHttpServer } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { ClusterWorkflowEngine, SingleRunner } from "effect/cluster"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { ClaimRepo } from "./claims/ClaimRepo.ts"
import { ClaimService } from "./claims/ClaimService.ts"
import { DocumentProcessing } from "./claims/DocumentProcessing.ts"
import { Pipeline } from "./claims/Pipeline.ts"
import { AppConfig } from "./config/AppConfig.ts"
import { Crm } from "./crm/Crm.ts"
import { DatabaseLive } from "./db/Database.ts"
import { DemoPlayer } from "./demo/DemoPlayer.ts"
import { Ocr } from "./document/Ocr.ts"
import { Prepare } from "./document/Prepare.ts"
import { SourceLocator } from "./document/SourceLocator.ts"
import { GroundTruthStore } from "./groundtruth/GroundTruthStore.ts"
import { AllHandlers, GroundTruthPageRoutes, PageRoutes, StaticRoutes } from "./http/Handlers.ts"
import { DocumentClassifier, Extractor } from "./llm/DocumentAi.ts"
import { LlmGateway } from "./llm/LlmGateway.ts"
import { Mailer } from "./mail/Mailer.ts"
import { Outbox } from "./mail/Outbox.ts"
import { ReferenceData } from "./registry/ReferenceData.ts"
import { Storage } from "./storage/Storage.ts"
import { ClaimActivities } from "./workflow/ClaimActivities.ts"
import { ClaimWorkflowLive } from "./workflow/ClaimWorkflow.ts"

/** Single runner on our Postgres; message storage, shard locks and timers live in `cluster_*` tables. */
export const WorkflowEngineLive = ClusterWorkflowEngine.layer.pipe(
  Layer.provideMerge(
    SingleRunner.layer({ runnerStorage: "sql", shardingConfig: { entityMessagePollInterval: "1 second" } })
  ),
  Layer.provide(NodeCrypto.layerDigest)
)

export const CrmLive = Layer.unwrap(
  Effect.map(AppConfig, (c) =>
    c.crmAdapter === "dataverse"
      ? Crm.layerDataverse.pipe(Layer.provide(FetchHttpClient.layer), Layer.orDie)
      : c.crmAdapter === "salesforce"
        ? Crm.layerSalesforce.pipe(Layer.provide(FetchHttpClient.layer), Layer.orDie)
        : Crm.layerPostgres
  )
)

/** Everything the workflow and the API need, minus HTTP. */
export const ServicesLive = Layer.merge(DemoPlayer.layer, GroundTruthStore.layer).pipe(
  Layer.provideMerge(ClaimService.layer),
  Layer.provideMerge(ClaimWorkflowLive),
  Layer.provideMerge(ClaimActivities.layer),
  Layer.provideMerge(Pipeline.layer),
  Layer.provideMerge(DocumentProcessing.layer),
  Layer.provideMerge(
    Layer.mergeAll(DocumentClassifier.layer, Extractor.layer).pipe(Layer.provideMerge(LlmGateway.layer))
  ),
  Layer.provideMerge(Layer.mergeAll(Outbox.layer, CrmLive).pipe(Layer.provideMerge(Mailer.layer))),
  Layer.provideMerge(
    Layer.mergeAll(ClaimRepo.layer, ReferenceData.layer, Storage.layer, Prepare.layer, Ocr.layer, SourceLocator.layer)
  ),
  Layer.provideMerge(WorkflowEngineLive),
  Layer.provideMerge(DatabaseLive)
)

/** Restarts workflows for claims stored before a crash but never started. */
export const RecoveryLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const claims = yield* ClaimService
    const n = yield* claims.recover
    if (n > 0) yield* Effect.logInfo(`Recovered ${n} claim(s) that were received but not started`)
  })
)

export const ApiLive = HttpApiBuilder.layer(ClaimsApi, { openapiPath: "/openapi.json" }).pipe(
  Layer.provide(AllHandlers)
)

export const HttpLive = Layer.unwrap(
  Effect.map(AppConfig, (config) =>
    HttpRouter.serve(Layer.mergeAll(ApiLive, PageRoutes, GroundTruthPageRoutes, StaticRoutes)).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { port: config.port }))
    )
  )
)

export const AppLive = Layer.mergeAll(HttpLive, RecoveryLive).pipe(
  Layer.provide(ServicesLive),
  Layer.provideMerge(AppConfig.layer)
)
