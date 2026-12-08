/**
 * The intake steps that run before a human gets involved: prepare (render,
 * straighten, OCR), classify, extract (+ locate sources), validate and decide.
 *
 * Each step reads its inputs from and writes its outputs to the claim row, so
 * it is idempotent and safe to replay as a workflow activity: running a step
 * twice gives the same row, and timeline events carry dedupe keys.
 */

import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  type AiCallInfo,
  type Decision,
  decide,
  defaultPolicy,
  type Extraction,
  type ExtractionStrategy,
  evaluateRules,
  type FieldEvidence,
  type FieldSource,
  fieldPaths,
  getFieldValue,
  isClaimDocument,
  type RuleResult,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { AppConfig } from "../config/AppConfig.ts"
import { Ocr } from "../document/Ocr.ts"
import { type OcrDocument, ocrTextWithLineNumbers } from "../document/OcrDocument.ts"
import { Prepare } from "../document/Prepare.ts"
import { SourceLocator } from "../document/SourceLocator.ts"
import { DocumentClassifier, Extractor } from "../llm/DocumentAi.ts"
import type { LlmFailure, LlmResult } from "../llm/LlmGateway.ts"
import { ReferenceData } from "../registry/ReferenceData.ts"
import { Storage } from "../storage/Storage.ts"
import { ClaimRepo } from "./ClaimRepo.ts"

export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  step: Schema.String,
  message: Schema.String
}) {}

export interface StoredPage {
  readonly page: number
  readonly width: number
  readonly height: number
  /** Prepared (straightened) page image, the one OCR boxes refer to. */
  readonly path: string
}

export const ClassifyStepResult = Schema.Struct({
  isClaim: Schema.Boolean,
  documentType: Schema.String,
  confidence: Schema.Number
})
export type ClassifyStepResult = typeof ClassifyStepResult.Type

/**
 * Combined confidence for one field: high when the model's value was found
 * verbatim in confident OCR text, lower when it couldn't be located (a vision
 * model may still be right, but nobody can point at it), and halved when the
 * model itself flagged the field as uncertain.
 */
/** Fields where a near miss is a different value: an amount off by one digit is wrong, not close. */
const exactFields =
  /^(serialNumber|installerVat|invoiceNumber|installDate|failureDate|totalAmount|labourHours|errorCode|submitterEmail|parts\.\d+\.(partNumber|amount))$/

export const fieldConfidence = (source: FieldSource | null, uncertain: boolean, path = ""): number => {
  let base = source === null ? 0.55 : 0.6 + 0.4 * Math.min(source.matchScore, source.ocrConfidence)
  // For IDs, dates and amounts only an exact match on the page is strong
  // evidence: a fuzzy match (€ 900 found for a model's 500) stays below the
  // auto-approval threshold.
  if (source !== null && exactFields.test(path) && source.matchScore < 0.999) base = Math.min(base, 0.7)
  return Math.round((uncertain ? base * 0.6 : base) * 1000) / 1000
}

/** The calendar date in Belgium for an instant (claims received just after midnight count as that day). */
export const brusselsDate = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Brussels",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(iso))

export const buildEvidence = (
  claim: WarrantyClaim,
  sources: Record<string, FieldSource | null>,
  uncertainFields: ReadonlyArray<string>
): Record<string, FieldEvidence> => {
  const uncertain = new Set(uncertainFields)
  const evidence: Record<string, FieldEvidence> = {}
  for (const path of fieldPaths(claim)) {
    if (getFieldValue(claim, path) === null) continue
    const source = sources[path] ?? null
    // The submitter's language is inferred from the text, never printed, so
    // there is nothing to locate; only the model's own doubt lowers it.
    const confidence =
      path === "submitterLanguage"
        ? uncertain.has(path)
          ? 0.5
          : 0.9
        : fieldConfidence(source, uncertain.has(path), path)
    evidence[path] = { confidence, source }
  }
  return evidence
}

const aiInfo = (r: LlmResult<unknown>): AiCallInfo => ({
  model: r.model,
  promptVersion: r.promptVersion,
  inputTokens: r.usage.inputTokens,
  outputTokens: r.usage.outputTokens,
  costUsd: r.costUsd,
  latencyMs: r.latencyMs,
  mode: r.mode
})

const llmStepError = (step: string) => (e: LlmFailure) =>
  new StepFailed({
    step,
    message:
      e._tag === "CassetteMiss"
        ? e.message
        : e._tag === "NoApiKey"
          ? `No ${e.provider} API key configured.`
          : `${e._tag}: ${e.message}`
  })

export class Pipeline extends Context.Service<
  Pipeline,
  {
    prepare(claimId: string): Effect.Effect<void, StepFailed>
    classify(claimId: string): Effect.Effect<ClassifyStepResult, StepFailed>
    extract(claimId: string, strategy?: ExtractionStrategy): Effect.Effect<void, StepFailed>
    /** `keepState` re-validates a waiting claim without changing its workflow state. */
    validate(
      claimId: string,
      options?: { readonly keepState?: boolean }
    ): Effect.Effect<ReadonlyArray<RuleResult>, StepFailed>
    decide(claimId: string): Effect.Effect<Decision, StepFailed>
    /** Re-locates the sources of a corrected value (no AI call). */
    relocate(
      claimId: string,
      values: WarrantyClaim,
      uncertain: ReadonlyArray<string>
    ): Effect.Effect<Extraction, StepFailed>
    pagePath(claimId: string, page: number): Effect.Effect<string | undefined>
  }
>()("claim-intake/claims/Pipeline") {
  static readonly layer = Layer.effect(
    Pipeline,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const repo = yield* ClaimRepo
      const storage = yield* Storage
      const prepareSvc = yield* Prepare
      const ocrSvc = yield* Ocr
      const locator = yield* SourceLocator
      const classifier = yield* DocumentClassifier
      const extractor = yield* Extractor
      const reference = yield* ReferenceData

      const load = (claimId: string, step: string) =>
        repo
          .find(claimId)
          .pipe(
            Effect.flatMap((row) =>
              row ? Effect.succeed(row) : Effect.fail(new StepFailed({ step, message: `Claim ${claimId} not found` }))
            )
          )

      const readPages = (pages: ReadonlyArray<StoredPage>) =>
        Effect.tryPromise({
          try: () => Promise.all(pages.map((p) => readFile(p.path).then((b) => new Uint8Array(b)))),
          catch: (e) => new StepFailed({ step: "read pages", message: String(e) })
        })

      const prepare = Effect.fn("Pipeline.prepare")(function* (claimId: string) {
        const row = yield* load(claimId, "prepare")
        yield* repo.patch(claimId, { state: "preparing" })
        const doc = yield* prepareSvc
          .prepare({ path: row.storage_path }, row.media_type, { outDir: join(storage.workDir(row.sha256), "pages") })
          .pipe(Effect.mapError((e) => new StepFailed({ step: "prepare", message: `${e._tag}: ${e.message}` })))
        const ocr = yield* ocrSvc
          .recognize(doc)
          .pipe(Effect.mapError((e) => new StepFailed({ step: "ocr", message: `${e._tag}: ${e.message}` })))
        const pages: Array<StoredPage> = doc.pages.map((p) => ({
          page: p.page,
          width: p.width,
          height: p.height,
          path: p.path
        }))
        yield* repo.patch(claimId, { pages, ocr })
        const words = ocr.pages.reduce((n, p) => n + p.words.length, 0)
        const turned = doc.pages.filter((p) => p.transform.rotation !== 0 || Math.abs(p.transform.deskewAngle) > 0.1)
        yield* repo.addEvent(claimId, {
          kind: "step",
          title: `Prepared ${pages.length} page${pages.length === 1 ? "" : "s"}`,
          detail: `${ocr.method === "pdf_text" ? "PDF text layer" : "Tesseract OCR (nld+fra+eng)"}: ${words} words.${
            turned.length > 0
              ? ` Straightened: ${turned.map((p) => `p${p.page} ${p.transform.rotation}° + ${p.transform.deskewAngle.toFixed(1)}°`).join(", ")}.`
              : ""
          }`,
          dedupeKey: `${claimId}:prepare`
        })
      })

      const classify = Effect.fn("Pipeline.classify")(function* (claimId: string) {
        const row = yield* load(claimId, "classify")
        yield* repo.patch(claimId, { state: "classifying" })
        const pages = (row.pages ?? []) as ReadonlyArray<StoredPage>
        const ocr = row.ocr as OcrDocument | null
        const [first] = yield* readPages(pages.slice(0, 1))
        const result = yield* classifier
          .classify({
            documentSha256: row.sha256,
            firstPage: first ?? new Uint8Array(),
            ocrSnippet: ocr ? ocrTextWithLineNumbers({ ...ocr, pages: ocr.pages.slice(0, 1) }).slice(0, 2000) : ""
          })
          .pipe(Effect.mapError(llmStepError("classify")))
        const classification = {
          documentType: result.value.documentType,
          // Self-reported by the model; keep it in range whatever it says.
          confidence: Math.min(1, Math.max(0, result.value.confidence)),
          reason: result.value.reason
        }
        const ai = aiInfo(result)
        yield* repo.patch(claimId, { classification })
        yield* repo.recordAiCall(claimId, "classify", ai)
        yield* repo.addEvent(claimId, {
          kind: "ai_call",
          title: `Classified as ${classification.documentType.replace("_", " ")} (${Math.round(classification.confidence * 100)}%)`,
          detail: classification.reason,
          ai,
          dedupeKey: `${claimId}:classify`
        })
        return {
          isClaim: isClaimDocument(classification.documentType),
          documentType: classification.documentType,
          confidence: classification.confidence
        }
      })

      const extract = Effect.fn("Pipeline.extract")(function* (claimId: string, strategy?: ExtractionStrategy) {
        const row = yield* load(claimId, "extract")
        yield* repo.patch(claimId, { state: "extracting" })
        const chosen = strategy ?? config.extractionStrategy
        const pages = (row.pages ?? []) as ReadonlyArray<StoredPage>
        const ocr = (row.ocr as OcrDocument | null) ?? { method: "tesseract" as const, pages: [] }
        const images = chosen === "A" || chosen === "D" ? yield* readPages(pages) : []
        const result = yield* extractor
          .extract(chosen, { documentSha256: row.sha256, pages: images, ocrText: ocrTextWithLineNumbers(ocr) })
          .pipe(Effect.mapError(llmStepError("extract")))
        const values = result.value.claim
        const sources = yield* locator.locate(ocr, values)
        const extraction: Extraction = {
          strategy: chosen,
          values,
          evidence: buildEvidence(values, sources, result.value.uncertainFields)
        }
        const ai = aiInfo(result)
        yield* repo.patch(claimId, { extraction })
        yield* repo.recordAiCall(claimId, "extract", ai)
        const located = Object.values(extraction.evidence).filter((e) => e.source !== null).length
        yield* repo.addEvent(claimId, {
          kind: "ai_call",
          title: `Extracted ${Object.keys(extraction.evidence).length} fields (strategy ${chosen})`,
          detail: `${located} located on the page by SourceLocator.${
            result.value.uncertainFields.length > 0
              ? ` Model unsure about: ${result.value.uncertainFields.join(", ")}.`
              : ""
          }`,
          ai,
          dedupeKey: `${claimId}:extract`
        })
      })

      const validate = Effect.fn("Pipeline.validate")(function* (
        claimId: string,
        options?: { readonly keepState?: boolean }
      ) {
        const row = yield* load(claimId, "validate")
        if (!options?.keepState) yield* repo.patch(claimId, { state: "validating" })
        const extraction = row.extraction as Extraction | null
        if (!extraction) return yield* new StepFailed({ step: "validate", message: "No extraction to validate" })
        const registry = yield* reference.registry
        const otherClaims = yield* reference.otherClaims(claimId)
        const rules = evaluateRules(extraction.values, {
          catalog: reference.catalog,
          registry,
          receivedDate: brusselsDate(row.received_at),
          otherClaims
        })
        yield* repo.patch(claimId, { rules })
        const failed = rules.filter((r) => r.status !== "pass")
        yield* repo.addEvent(claimId, {
          kind: "rules",
          title: `Rules: ${rules.filter((r) => r.status === "pass").length}/7 pass`,
          detail: failed.length === 0 ? "All rules pass." : failed.map((r) => `${r.rule} ${r.status}`).join(", "),
          dedupeKey: `${claimId}:validate:${createHash("sha256")
            .update(JSON.stringify([rules, extraction.values]))
            .digest("hex")
            .slice(0, 16)}`
        })
        return rules
      })

      const decideStep = Effect.fn("Pipeline.decide")(function* (claimId: string) {
        const row = yield* load(claimId, "decide")
        const extraction = row.extraction as Extraction | null
        if (!extraction) return yield* new StepFailed({ step: "decide", message: "No extraction" })
        const classification = row.classification as { confidence: number } | null
        const decision = decide({
          values: extraction.values,
          evidence: extraction.evidence,
          rules: (row.rules ?? []) as ReadonlyArray<RuleResult>,
          documentConfidence: classification?.confidence ?? 0,
          policy: defaultPolicy
        })
        yield* repo.patch(claimId, { decision })
        return decision
      })

      const relocate = Effect.fn("Pipeline.relocate")(function* (
        claimId: string,
        values: WarrantyClaim,
        uncertain: ReadonlyArray<string>
      ) {
        const row = yield* load(claimId, "relocate")
        const ocr = (row.ocr as OcrDocument | null) ?? { method: "tesseract" as const, pages: [] }
        const previous = row.extraction as Extraction | null
        const sources = yield* locator.locate(ocr, values)
        return {
          strategy: previous?.strategy ?? config.extractionStrategy,
          values,
          evidence: buildEvidence(values, sources, uncertain)
        } satisfies Extraction
      })

      const pagePath = (claimId: string, page: number) =>
        repo
          .find(claimId)
          .pipe(
            Effect.map((row) => ((row?.pages ?? []) as ReadonlyArray<StoredPage>).find((p) => p.page === page)?.path)
          )

      return Pipeline.of({ prepare, classify, extract, validate, decide: decideStep, relocate, pagePath })
    })
  )
}
