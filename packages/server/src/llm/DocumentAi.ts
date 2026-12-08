/**
 * DocumentClassifier and Extractor: the two AI steps of the intake workflow.
 * Both go through the LlmGateway (cassettes, cost, tracing).
 */
import type { ExtractionStrategy } from "@claim-intake/domain"
import { Context, Effect, Layer } from "effect"
import { type ContentPart, type LlmFailure, LlmGateway, type LlmResult } from "./LlmGateway.ts"
import {
  CLASSIFY_VERSION,
  ClassifyOutput,
  classifySystem,
  classifyUser,
  EXTRACT_VERSION,
  ExtractOutput,
  extractSystem,
  extractUserText,
  extractUserVision
} from "./Prompts.ts"

export const SONNET = "claude-sonnet-5-5"
export const HAIKU = "claude-haiku-5-5"

export interface StrategySpec {
  readonly provider: "anthropic" | "openrouter"
  readonly model: string
  readonly input: "vision" | "text"
}

export const strategies: Record<ExtractionStrategy, StrategySpec> = {
  A: { provider: "anthropic", model: SONNET, input: "vision" },
  B: { provider: "anthropic", model: HAIKU, input: "text" },
  C: { provider: "anthropic", model: SONNET, input: "text" },
  D: { provider: "openrouter", model: "openrouter", input: "vision" }
}

export interface ClassifyInput {
  readonly documentSha256: string
  /** First page, downscaled PNG. */
  readonly firstPage: Uint8Array
  readonly ocrSnippet: string
}

export interface ExtractInput {
  readonly documentSha256: string
  readonly pages: ReadonlyArray<Uint8Array>
  /** OCR text with page/line prefixes. */
  readonly ocrText: string
}

export class DocumentClassifier extends Context.Service<
  DocumentClassifier,
  { classify(input: ClassifyInput): Effect.Effect<LlmResult<ClassifyOutput>, LlmFailure> }
>()("claim-intake/llm/DocumentClassifier") {
  static readonly layer = Layer.effect(
    DocumentClassifier,
    Effect.gen(function* () {
      const llm = yield* LlmGateway
      const classify = Effect.fn("DocumentClassifier.classify")(function* (input: ClassifyInput) {
        const content: Array<ContentPart> = [
          { type: "text", text: classifyUser(input.ocrSnippet) },
          { type: "image", mediaType: "image/png", data: input.firstPage }
        ]
        return yield* llm.generate({
          step: "classify",
          provider: "anthropic",
          model: HAIKU,
          promptVersion: CLASSIFY_VERSION,
          system: classifySystem,
          content,
          schema: ClassifyOutput,
          objectName: "document_classification",
          maxTokens: 2000,
          effort: "low",
          documentSha256: input.documentSha256
        })
      })
      return DocumentClassifier.of({ classify })
    })
  )
}

export class Extractor extends Context.Service<
  Extractor,
  { extract(strategy: ExtractionStrategy, input: ExtractInput): Effect.Effect<LlmResult<ExtractOutput>, LlmFailure> }
>()("claim-intake/llm/Extractor") {
  static readonly layer = Layer.effect(
    Extractor,
    Effect.gen(function* () {
      const llm = yield* LlmGateway
      const extract = Effect.fn("Extractor.extract")(function* (strategy: ExtractionStrategy, input: ExtractInput) {
        const spec = strategies[strategy]
        const content: Array<ContentPart> =
          spec.input === "vision"
            ? [
                { type: "text", text: extractUserVision },
                ...input.pages.map((data) => ({ type: "image" as const, mediaType: "image/png" as const, data }))
              ]
            : [{ type: "text", text: extractUserText(input.ocrText) }]
        return yield* llm.generate({
          step: "extract",
          provider: spec.provider,
          model: spec.model,
          promptVersion: EXTRACT_VERSION,
          system: extractSystem,
          content,
          schema: ExtractOutput,
          objectName: "warranty_claim",
          maxTokens: 8000,
          effort: "low",
          documentSha256: input.documentSha256,
          strategy
        })
      })
      return Extractor.of({ extract })
    })
  )
}
