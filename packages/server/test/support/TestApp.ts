/**
 * The real workflow, engine (cluster on the test Postgres), activities, CRM,
 * outbox and claim service, with a scripted Pipeline instead of OCR and LLM
 * calls, an in-memory mailer and second-scale timers.
 *
 * Scenarios are chosen by the uploaded file name: `<scenario>-<total>-<n>.pdf`
 * with scenario one of auto | review | suggest | notaclaim | fail.
 */

import { randomBytes } from "node:crypto"
import { type Decision, type Extraction, emptyClaim, type RuleResult, ruleIds } from "@claim-intake/domain"
import { Effect, Layer, ManagedRuntime, Redacted } from "effect"
import { WorkflowEngineLive } from "../../src/App.ts"
import { ClaimRepo } from "../../src/claims/ClaimRepo.ts"
import { ClaimService } from "../../src/claims/ClaimService.ts"
import { Pipeline, StepFailed } from "../../src/claims/Pipeline.ts"
import { AppConfig, repoRoot } from "../../src/config/AppConfig.ts"
import { Crm } from "../../src/crm/Crm.ts"
import { DatabaseLive } from "../../src/db/Database.ts"
import { type Email, Mailer } from "../../src/mail/Mailer.ts"
import { Outbox } from "../../src/mail/Outbox.ts"
import { ReferenceData } from "../../src/registry/ReferenceData.ts"
import { Storage } from "../../src/storage/Storage.ts"
import { ClaimActivities } from "../../src/workflow/ClaimActivities.ts"
import { ClaimWorkflowLive } from "../../src/workflow/ClaimWorkflow.ts"
import { databaseUrl, ensureFreshDatabase } from "./TestDb.ts"

export const testTimers = { reminderMs: 1500, escalationMs: 3000, staleMs: 4500 }

const scenarioOf = (fileName: string) => {
  const [scenario = "review", total = "200"] = fileName.replace(/\.pdf$/, "").split("-")
  return { scenario, total: Number(total) }
}

const FakePipeline = Layer.effect(
  Pipeline,
  Effect.gen(function* () {
    const repo = yield* ClaimRepo
    const row = (id: string) => repo.find(id).pipe(Effect.map((r) => r!))
    return Pipeline.of({
      prepare: (id) => repo.patch(id, { state: "preparing", pages: [] }),
      classify: (id) =>
        Effect.gen(function* () {
          const { scenario } = scenarioOf((yield* row(id)).file_name)
          yield* repo.patch(id, { state: "classifying" })
          if (scenario === "fail") return yield* new StepFailed({ step: "classify", message: "scripted failure" })
          const isClaim = scenario !== "notaclaim"
          return { isClaim, documentType: isClaim ? "claim_form" : "invoice", confidence: 0.97 }
        }),
      extract: (id) =>
        Effect.gen(function* () {
          const { total } = scenarioOf((yield* row(id)).file_name)
          const values = {
            ...emptyClaim,
            submitterName: "Test Submitter",
            submitterEmail: `submitter-${id.slice(0, 6)}@test.example`,
            submitterLanguage: "en" as const,
            totalAmount: total
          }
          const extraction: Extraction = { strategy: "B", values, evidence: {} }
          yield* repo.patch(id, { state: "extracting", extraction })
        }),
      validate: (id) =>
        Effect.gen(function* () {
          const { scenario } = scenarioOf((yield* row(id)).file_name)
          const rules: Array<RuleResult> = ruleIds.map((rule) => ({
            rule,
            status: scenario === "suggest" && rule === "R4" ? "fail" : "pass",
            message: "scripted",
            fields: []
          }))
          yield* repo.patch(id, { state: "validating", rules })
          return rules
        }),
      decide: (id) =>
        Effect.gen(function* () {
          const { scenario, total } = scenarioOf((yield* row(id)).file_name)
          const decision: Decision = {
            outcome: scenario === "auto" ? "auto_approve" : scenario === "suggest" ? "suggest_reject" : "review",
            reasons: [],
            requiresSecondApproval: total > 1500
          }
          yield* repo.patch(id, { decision })
          return decision
        }),
      relocate: (id) => row(id).pipe(Effect.map((r) => r.extraction as Extraction)),
      pagePath: () => Effect.succeed(undefined)
    })
  })
)

export const makeTestLayer = (sent: Array<Email>, dbName: string) =>
  ClaimService.layer.pipe(
    Layer.provideMerge(ClaimWorkflowLive),
    Layer.provideMerge(ClaimActivities.layer),
    Layer.provideMerge(FakePipeline),
    Layer.provideMerge(Layer.mergeAll(Outbox.layer, Crm.layerPostgres)),
    Layer.provideMerge(Mailer.layerMemory(sent)),
    Layer.provideMerge(Layer.mergeAll(ClaimRepo.layer, ReferenceData.layerFiles, Storage.layer)),
    Layer.provideMerge(WorkflowEngineLive),
    Layer.provideMerge(DatabaseLive),
    Layer.provideMerge(
      AppConfig.test({
        databaseUrl: Redacted.make(databaseUrl(dbName)),
        timers: testTimers,
        storageDir: `${repoRoot}var/test-storage`
      })
    )
  )

export type TestServices = ClaimService | ClaimRepo

/** An app instance that can be "restarted" (runtime disposed and rebuilt) mid-test. */
export const makeTestApp = (dbName: string) => {
  const sent: Array<Email> = []
  let runtime = ManagedRuntime.make(makeTestLayer(sent, dbName))
  return {
    sent,
    /** Drops and recreates the suite's database, then builds the app. */
    init: async () => {
      await Effect.runPromise(ensureFreshDatabase(dbName))
      await runtime.runPromise(Effect.void)
    },
    run: <A, E>(effect: Effect.Effect<A, E, TestServices>) => runtime.runPromise(effect),
    restart: async () => {
      await runtime.dispose()
      runtime = ManagedRuntime.make(makeTestLayer(sent, dbName))
      // Build eagerly so the runner re-acquires its shards and resumes work.
      await runtime.runPromise(Effect.void)
    },
    dispose: () => runtime.dispose()
  }
}

export const uploadScenario = (scenario: string, total: number) =>
  Effect.gen(function* () {
    const claims = yield* ClaimService
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, ...randomBytes(32)])
    const { id } = yield* claims.upload({
      name: `${scenario}-${total}-${Date.now()}.pdf`,
      bytes,
      contentType: "application/pdf"
    })
    return id as string
  })

export const waitFor = <A>(
  effect: Effect.Effect<A, never, TestServices>,
  predicate: (a: A) => boolean,
  timeoutMs = 15_000
) =>
  Effect.gen(function* () {
    const started = Date.now()
    while (true) {
      const a = yield* effect
      if (predicate(a)) return a
      if (Date.now() - started > timeoutMs)
        return yield* Effect.die(new Error(`waitFor timed out; last value: ${JSON.stringify(a)}`))
      yield* Effect.sleep("150 millis")
    }
  })

export const claimRow = (id: string) => Effect.flatMap(ClaimRepo, (r) => r.find(id)).pipe(Effect.map((r) => r!))
