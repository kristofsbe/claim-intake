/**
 * The intake steps of the claim workflow: read (render, straighten, OCR),
 * classify, extract (+ locate sources), assess (rules + decision).
 *
 * The work itself is DocumentProcessing (shared with the eval runner); this
 * service adds the claim row around it. Each step reads its inputs from and
 * writes its outputs to the claim row, so it is idempotent and safe to replay
 * as a workflow activity, and timeline events carry dedupe keys.
 */
import { createHash } from "node:crypto"
import { join } from "node:path"
import type { Decision, Extraction, ExtractionStrategy, WarrantyClaim } from "@claim-intake/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { AppConfig } from "../config/AppConfig.ts"
import type { OcrDocument } from "../document/OcrDocument.ts"
import { Storage } from "../storage/Storage.ts"
import { ClaimRepo, type ClaimRow, type StoredPage } from "./ClaimRepo.ts"
import { DocumentProcessing, type ReadDocument, StepFailed } from "./DocumentProcessing.ts"

export { buildEvidence, fieldConfidence, StepFailed } from "./DocumentProcessing.ts"

/** The stored OCR result. It has no schema (it never crosses the API), so this is the one place it is cast. */
const ocrOf = (row: ClaimRow): OcrDocument => (row.ocr as OcrDocument | null) ?? { method: "tesseract", pages: [] }
const readDocument = (row: ClaimRow): ReadDocument => ({ sha256: row.sha256, pages: row.pages, ocr: ocrOf(row) })

export const ClassifyStepResult = Schema.Struct({
  isClaim: Schema.Boolean,
  documentType: Schema.String,
  confidence: Schema.Number
})
export type ClassifyStepResult = typeof ClassifyStepResult.Type

/** The calendar date in Belgium for an instant (claims received just after midnight count as that day). */
export const brusselsDate = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Brussels",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(iso))

export class Pipeline extends Context.Service<
  Pipeline,
  {
    prepare(claimId: string): Effect.Effect<void, StepFailed>
    classify(claimId: string): Effect.Effect<ClassifyStepResult, StepFailed>
    extract(claimId: string, strategy?: ExtractionStrategy): Effect.Effect<void, StepFailed>
    /** Rules + decision. `keepState` re-assesses a waiting claim without changing its workflow state. */
    assess(claimId: string, options?: { readonly keepState?: boolean }): Effect.Effect<Decision, StepFailed>
    /** Re-locates the sources of corrected values (no AI call). */
    relocate(claimId: string, values: WarrantyClaim): Effect.Effect<Extraction, StepFailed>
    pagePath(claimId: string, page: number): Effect.Effect<string | undefined>
  }
>()("claim-intake/claims/Pipeline") {
  static readonly layer = Layer.effect(
    Pipeline,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const repo = yield* ClaimRepo
      const storage = yield* Storage
      const processing = yield* DocumentProcessing

      const load = (claimId: string, step: string) =>
        repo
          .find(claimId)
          .pipe(
            Effect.flatMap((row) =>
              row ? Effect.succeed(row) : Effect.fail(new StepFailed({ step, message: `Claim ${claimId} not found` }))
            )
          )

      const prepare = Effect.fn("Pipeline.prepare")(function* (claimId: string) {
        const row = yield* load(claimId, "prepare")
        yield* repo.patch(claimId, { state: "preparing" })
        const { prepared, ocr } = yield* processing.read(
          { path: row.storage_path, mediaType: row.media_type },
          join(storage.workDir(row.sha256), "pages")
        )
        const pages: Array<StoredPage> = prepared.pages.map((p) => ({
          page: p.page,
          width: p.width,
          height: p.height,
          path: p.path
        }))
        yield* repo.patch(claimId, { pages, ocr })
        const words = ocr.pages.reduce((n, p) => n + p.words.length, 0)
        const turned = prepared.pages.filter(
          (p) => p.transform.rotation !== 0 || Math.abs(p.transform.deskewAngle) > 0.1
        )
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
        const { classification, isClaim, ai } = yield* processing.classify(readDocument(row))
        yield* repo.patch(claimId, { classification })
        yield* repo.recordAiCall(claimId, "classify", ai)
        yield* repo.addEvent(claimId, {
          kind: "ai_call",
          title: `Classified as ${classification.documentType.replace("_", " ")} (${Math.round(classification.confidence * 100)}%)`,
          detail: classification.reason,
          ai,
          dedupeKey: `${claimId}:classify`
        })
        return { isClaim, documentType: classification.documentType, confidence: classification.confidence }
      })

      const extract = Effect.fn("Pipeline.extract")(function* (claimId: string, strategy?: ExtractionStrategy) {
        const row = yield* load(claimId, "extract")
        yield* repo.patch(claimId, { state: "extracting" })
        const chosen = strategy ?? config.extractionStrategy
        const { extraction, uncertainFields, ai } = yield* processing.extract(chosen, readDocument(row))
        yield* repo.patch(claimId, { extraction })
        yield* repo.recordAiCall(claimId, "extract", ai)
        const located = Object.values(extraction.evidence).filter((e) => e.source !== null).length
        yield* repo.addEvent(claimId, {
          kind: "ai_call",
          title: `Extracted ${Object.keys(extraction.evidence).length} fields (strategy ${chosen})`,
          detail: `${located} located on the page by SourceLocator.${
            uncertainFields.length > 0 ? ` Model unsure about: ${uncertainFields.join(", ")}.` : ""
          }`,
          ai,
          dedupeKey: `${claimId}:extract`
        })
      })

      const assess = Effect.fn("Pipeline.assess")(function* (
        claimId: string,
        options?: { readonly keepState?: boolean }
      ) {
        const row = yield* load(claimId, "assess")
        if (!options?.keepState) yield* repo.patch(claimId, { state: "validating" })
        const extraction = row.extraction
        if (!extraction) return yield* new StepFailed({ step: "assess", message: "No extraction to assess" })
        const { rules, decision } = yield* processing.assess({
          extraction,
          documentConfidence: row.classification?.confidence ?? 0,
          receivedDate: brusselsDate(row.received_at),
          claimId
        })
        yield* repo.patch(claimId, { rules, decision })
        const failed = rules.filter((r) => r.status !== "pass")
        yield* repo.addEvent(claimId, {
          kind: "rules",
          title: `Rules: ${rules.filter((r) => r.status === "pass").length}/7 pass`,
          detail: failed.length === 0 ? "All rules pass." : failed.map((r) => `${r.rule} ${r.status}`).join(", "),
          dedupeKey: `${claimId}:assess:${createHash("sha256")
            .update(JSON.stringify([rules, extraction.values]))
            .digest("hex")
            .slice(0, 16)}`
        })
        return decision
      })

      const relocate = Effect.fn("Pipeline.relocate")(function* (claimId: string, values: WarrantyClaim) {
        const row = yield* load(claimId, "relocate")
        return yield* processing.locate(
          readDocument(row),
          values,
          row.extraction?.strategy ?? config.extractionStrategy
        )
      })

      const pagePath = (claimId: string, page: number) =>
        repo.find(claimId).pipe(Effect.map((row) => row?.pages.find((p) => p.page === page)?.path))

      return Pipeline.of({ prepare, classify, extract, assess, relocate, pagePath })
    })
  )
}
