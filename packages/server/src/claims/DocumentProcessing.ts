/**
 * How a document becomes a decision, with no storage involved:
 *
 *   prepare (render, straighten) → OCR → classify → extract → locate sources
 *   → rules R1–R7 → decide
 *
 * The workflow's Pipeline runs these steps one at a time as durable
 * activities and stores each result on the claim; the eval runner runs the
 * same steps back to back on the dataset. Both go through this module, so
 * what is evaluated is what runs in production.
 */

import { readFile } from "node:fs/promises"
import {
  type AiCallInfo,
  type Classification,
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
import { Ocr } from "../document/Ocr.ts"
import { type OcrDocument, ocrTextWithLineNumbers } from "../document/OcrDocument.ts"
import { Prepare, type PreparedDocument } from "../document/Prepare.ts"
import { SourceLocator } from "../document/SourceLocator.ts"
import { DocumentClassifier, Extractor } from "../llm/DocumentAi.ts"
import type { LlmFailure, LlmResult } from "../llm/LlmGateway.ts"
import { toWarrantyClaim } from "../llm/Prompts.ts"
import { ReferenceData } from "../registry/ReferenceData.ts"

export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  step: Schema.String,
  message: Schema.String
}) {}

/** A prepared document: its page images (straightened) and the OCR words on them. */
export interface ReadDocument {
  readonly sha256: string
  readonly pages: ReadonlyArray<{ readonly page: number; readonly path: string }>
  readonly ocr: OcrDocument
}

/** Fields where a near miss is a different value: an amount off by one digit is wrong, not close. */
const exactFields =
  /^(serialNumber|installerVat|invoiceNumber|installDate|failureDate|totalAmount|labourHours|errorCode|submitterEmail|parts\.\d+\.(partNumber|amount))$/

/**
 * Combined confidence for one field: high when the model's value was found
 * verbatim in confident OCR text, lower when it couldn't be located (a vision
 * model may still be right, but nobody can point at it), and lower again when
 * the model itself flagged the field as uncertain. For IDs, dates and amounts
 * only an exact match on the page is strong evidence.
 */
export const fieldConfidence = (source: FieldSource | null, uncertain: boolean, path = ""): number => {
  let base = source === null ? 0.55 : 0.6 + 0.4 * Math.min(source.matchScore, source.ocrConfidence)
  if (source !== null && exactFields.test(path) && source.matchScore < 0.999) base = Math.min(base, 0.7)
  return Math.round((uncertain ? base * 0.6 : base) * 1000) / 1000
}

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

const readPages = (pages: ReadDocument["pages"]) =>
  Effect.tryPromise({
    try: () => Promise.all(pages.map((p) => readFile(p.path).then((b) => new Uint8Array(b)))),
    catch: (e) => new StepFailed({ step: "read pages", message: String(e) })
  })

export class DocumentProcessing extends Context.Service<
  DocumentProcessing,
  {
    /** Render and straighten the pages, then OCR them (or read the PDF's text layer). */
    read(
      source: { readonly path: string; readonly mediaType: string },
      outDir: string
    ): Effect.Effect<{ readonly prepared: PreparedDocument; readonly ocr: OcrDocument }, StepFailed>
    classify(
      doc: ReadDocument
    ): Effect.Effect<
      { readonly classification: Classification; readonly isClaim: boolean; readonly ai: AiCallInfo },
      StepFailed
    >
    extract(
      strategy: ExtractionStrategy,
      doc: ReadDocument
    ): Effect.Effect<
      { readonly extraction: Extraction; readonly uncertainFields: ReadonlyArray<string>; readonly ai: AiCallInfo },
      StepFailed
    >
    /** Where corrected values are printed (no model call). */
    locate(doc: ReadDocument, values: WarrantyClaim, strategy: ExtractionStrategy): Effect.Effect<Extraction>
    /** Rules R1–R7 against the registry, then the decision policy. */
    assess(input: {
      readonly extraction: Extraction
      readonly documentConfidence: number
      readonly receivedDate: string
      /** Excluded from the duplicate check (the claim itself), or null for evals. */
      readonly claimId: string | null
    }): Effect.Effect<{ readonly rules: ReadonlyArray<RuleResult>; readonly decision: Decision }>
  }
>()("claim-intake/claims/DocumentProcessing") {
  static readonly layer = Layer.effect(
    DocumentProcessing,
    Effect.gen(function* () {
      const prepare = yield* Prepare
      const ocr = yield* Ocr
      const locator = yield* SourceLocator
      const classifier = yield* DocumentClassifier
      const extractor = yield* Extractor
      const reference = yield* ReferenceData

      const read = Effect.fn("DocumentProcessing.read")(function* (
        source: { readonly path: string; readonly mediaType: string },
        outDir: string
      ) {
        const prepared = yield* prepare
          .prepare({ path: source.path }, source.mediaType, { outDir })
          .pipe(Effect.mapError((e) => new StepFailed({ step: "prepare", message: `${e._tag}: ${e.message}` })))
        const words = yield* ocr
          .recognize(prepared)
          .pipe(Effect.mapError((e) => new StepFailed({ step: "ocr", message: `${e._tag}: ${e.message}` })))
        return { prepared, ocr: words }
      })

      const classify = Effect.fn("DocumentProcessing.classify")(function* (doc: ReadDocument) {
        const [first] = yield* readPages(doc.pages.slice(0, 1))
        const result = yield* classifier
          .classify({
            documentSha256: doc.sha256,
            firstPage: first ?? new Uint8Array(),
            ocrSnippet: ocrTextWithLineNumbers({ ...doc.ocr, pages: doc.ocr.pages.slice(0, 1) }).slice(0, 2000)
          })
          .pipe(Effect.mapError(llmStepError("classify")))
        const classification: Classification = {
          documentType: result.value.documentType,
          // Self-reported by the model; keep it in range whatever it says.
          confidence: Math.min(1, Math.max(0, result.value.confidence)),
          reason: result.value.reason
        }
        return { classification, isClaim: isClaimDocument(classification.documentType), ai: aiInfo(result) }
      })

      const extract = Effect.fn("DocumentProcessing.extract")(function* (
        strategy: ExtractionStrategy,
        doc: ReadDocument
      ) {
        const images = strategy === "A" ? yield* readPages(doc.pages) : []
        const result = yield* extractor
          .extract(strategy, { documentSha256: doc.sha256, pages: images, ocrText: ocrTextWithLineNumbers(doc.ocr) })
          .pipe(Effect.mapError(llmStepError("extract")))
        const values = toWarrantyClaim(result.value.claim)
        const sources = yield* locator.locate(doc.ocr, values)
        return {
          extraction: { strategy, values, evidence: buildEvidence(values, sources, result.value.uncertainFields) },
          uncertainFields: result.value.uncertainFields,
          ai: aiInfo(result)
        }
      })

      const locate = (doc: ReadDocument, values: WarrantyClaim, strategy: ExtractionStrategy) =>
        locator
          .locate(doc.ocr, values)
          .pipe(Effect.map((sources) => ({ strategy, values, evidence: buildEvidence(values, sources, []) })))

      const assess = Effect.fn("DocumentProcessing.assess")(function* (input: {
        readonly extraction: Extraction
        readonly documentConfidence: number
        readonly receivedDate: string
        readonly claimId: string | null
      }) {
        const rules = evaluateRules(input.extraction.values, {
          catalog: reference.catalog,
          registry: yield* reference.registry,
          receivedDate: input.receivedDate,
          otherClaims: yield* reference.otherClaims(input.claimId)
        })
        const decision = decide({
          values: input.extraction.values,
          evidence: input.extraction.evidence,
          rules,
          documentConfidence: input.documentConfidence,
          policy: defaultPolicy
        })
        return { rules, decision }
      })

      return DocumentProcessing.of({ read, classify, extract, locate, assess })
    })
  )
}
