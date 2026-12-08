/**
 * The one place the app talks to language models. Every call goes through a
 * cassette so runs are reproducible and cheap:
 *
 * - `live`   calls the provider.
 * - `record` calls the provider and writes the response to cassettes/recorded.
 * - `replay` answers from cassettes/recorded only (no key needed); a miss is a
 *            typed `CassetteMiss` and the step fails.
 *
 * Cassettes are keyed by model + prompt version + step + strategy + the
 * document's SHA-256; a hash of the exact rendered input is stored alongside
 * to warn when OCR or rendering changed since the recording.
 */

import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic"
import { Config, Context, Effect, Layer, Option, type Redacted, Schema } from "effect"
import { LanguageModel, Prompt } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { AppConfig, type LlmMode } from "../config/AppConfig.ts"
import { costUsd } from "./Pricing.ts"

export type LlmStep = "classify" | "extract"

export type ContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mediaType: "image/png" | "image/jpeg"; readonly data: Uint8Array }

export interface LlmRequest<S extends Schema.Top> {
  readonly step: LlmStep
  readonly model: string
  readonly promptVersion: string
  readonly system: string
  readonly content: ReadonlyArray<ContentPart>
  readonly schema: S
  readonly objectName: string
  readonly maxTokens: number
  readonly effort?: "low" | "medium" | "high"
  /** Part of the cassette key. */
  readonly documentSha256: string
  /** Extraction strategy; part of the cassette key. */
  readonly strategy?: string
}

export interface LlmUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

export interface LlmResult<A> {
  readonly value: A
  readonly model: string
  readonly promptVersion: string
  readonly usage: LlmUsage
  readonly costUsd: number
  readonly latencyMs: number
  readonly mode: LlmMode
  readonly inputPreview: string
  readonly outputJson: string
}

export class LlmError extends Schema.TaggedError<LlmError>()("LlmError", {
  model: Schema.String,
  message: Schema.String
}) {}

export class CassetteMiss extends Schema.TaggedError<CassetteMiss>()("CassetteMiss", {
  mode: Schema.String,
  key: Schema.String,
  message: Schema.String
}) {}

export class NoApiKey extends Schema.TaggedError<NoApiKey>()("NoApiKey", {
  provider: Schema.String
}) {}

export class ExtractionSchemaError extends Schema.TaggedError<ExtractionSchemaError>()("ExtractionSchemaError", {
  model: Schema.String,
  message: Schema.String
}) {}

export type LlmFailure = LlmError | CassetteMiss | NoApiKey | ExtractionSchemaError

export const CassetteEntry = Schema.Struct({
  kind: Schema.Literal("recorded"),
  key: Schema.String,
  step: Schema.String,
  model: Schema.String,
  promptVersion: Schema.String,
  documentSha256: Schema.String,
  strategy: Schema.NullOr(Schema.String),
  /** Hash of the exact rendered input (prompt text and image pixels) at record time. */
  inputHash: Schema.optional(Schema.String),
  recordedAt: Schema.String,
  output: Schema.Unknown,
  usage: Schema.Struct({ inputTokens: Schema.Number, outputTokens: Schema.Number }),
  latencyMs: Schema.Number
})
export type CassetteEntry = typeof CassetteEntry.Type

/**
 * Hash of an image's content. For PNGs only the header and pixel data count
 * (IHDR, PLTE, IDAT), so metadata such as ImageMagick's tIME/tEXt timestamps
 * doesn't change the cassette key between runs.
 */
export const imageContentHash = (data: Uint8Array): string => {
  const h = createHash("sha256")
  const isPng = data.length > 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
  if (!isPng) return h.update(data).digest("hex")
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let i = 8
  while (i + 8 <= data.length) {
    const length = view.getUint32(i)
    const type = String.fromCharCode(data[i + 4]!, data[i + 5]!, data[i + 6]!, data[i + 7]!)
    if (type === "IHDR" || type === "PLTE" || type === "IDAT") h.update(data.subarray(i + 4, i + 8 + length))
    i += 12 + length
  }
  return h.digest("hex")
}

export const inputHash = (req: Pick<LlmRequest<Schema.Top>, "system" | "content" | "maxTokens" | "effort">) => {
  const h = createHash("sha256")
  h.update(req.system)
  h.update(`|max=${req.maxTokens}|effort=${req.effort ?? ""}`)
  for (const part of req.content) {
    if (part.type === "text") h.update(`|t:${part.text}`)
    else h.update(`|i:${part.mediaType}:${imageContentHash(part.data)}`)
  }
  return h.digest("hex")
}

/**
 * Cassette key: model + prompt version + step + strategy + the SHA-256 of the
 * submitted document. The rendered input (OCR text, page pixels) is derived
 * from the document, but tesseract and ImageMagick versions differ slightly
 * between machines (this laptop, CI, the Docker image), so keying on it would
 * make recordings unportable. Its hash is stored in the entry instead, and a
 * mismatch on replay is logged as a warning.
 */
export const cassetteKey = (req: LlmRequest<Schema.Top>) =>
  createHash("sha256")
    .update(`${req.model}|${req.promptVersion}|${req.step}|${req.strategy ?? "-"}|${req.documentSha256}`)
    .digest("hex")
    .slice(0, 32)

export const recordedPath = (dir: string, req: LlmRequest<Schema.Top>) =>
  join(dir, "recorded", req.step, req.model.replace(/[^a-z0-9.-]/gi, "_"), `${cassetteKey(req)}.json`)

const toPrompt = (req: LlmRequest<Schema.Top>): Prompt.Prompt =>
  Prompt.make([
    { role: "system", content: req.system },
    {
      role: "user",
      content: req.content.map((p) =>
        p.type === "text"
          ? { type: "text" as const, text: p.text }
          : { type: "file" as const, mediaType: p.mediaType, data: p.data }
      )
    }
  ])

const preview = (req: LlmRequest<Schema.Top>) =>
  [
    `[system] ${req.system.slice(0, 400)}${req.system.length > 400 ? "…" : ""}`,
    ...req.content.map((p) =>
      p.type === "text"
        ? `[text] ${p.text.slice(0, 1500)}${p.text.length > 1500 ? "…" : ""}`
        : `[${p.mediaType} ${p.data.length} bytes]`
    )
  ].join("\n")

export class LlmGateway extends Context.Service<
  LlmGateway,
  {
    readonly mode: LlmMode
    generate<S extends Schema.Top>(
      req: LlmRequest<S>
    ): Effect.Effect<LlmResult<S["Type"]>, LlmFailure, S["DecodingServices"]>
  }
>()("claim-intake/llm/LlmGateway") {
  static readonly layer = Layer.effect(
    LlmGateway,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const mode = config.llmMode
      // Test override (a local mock of the Messages API). Deliberately not the
      // standard ANTHROPIC_BASE_URL, which tools on a developer machine may set.
      const anthropicUrl = yield* Config.option(Config.String("CLAIM_INTAKE_ANTHROPIC_URL"))

      const decode = <S extends Schema.Top>(req: LlmRequest<S>, output: unknown) =>
        Schema.decodeUnknownEffect(req.schema)(output).pipe(
          Effect.mapError((e) => new ExtractionSchemaError({ model: req.model, message: e.message }))
        )

      const callLive = <S extends Schema.Top>(req: LlmRequest<S>) =>
        Effect.gen(function* () {
          const started = Date.now()
          const prompt = toPrompt(req)
          const modelLayer = yield* Option.match(config.anthropicApiKey, {
            onNone: () => Effect.fail(new NoApiKey({ provider: "anthropic" })),
            onSome: (apiKey) =>
              Effect.succeed(
                AnthropicLanguageModel.model(req.model, {
                  max_tokens: req.maxTokens,
                  ...(req.effort ? { output_config: { effort: req.effort } } : {})
                }).pipe(
                  Layer.provide(
                    AnthropicClient.layer({
                      apiKey,
                      ...Option.match(anthropicUrl, { onNone: () => ({}), onSome: (apiUrl) => ({ apiUrl }) })
                    })
                  ),
                  Layer.provide(FetchHttpClient.layer)
                )
              )
          })
          const response = yield* LanguageModel.generateObject({
            prompt,
            // biome-ignore lint/suspicious/noExplicitAny: the object schema is the caller's; decoded again below.
            schema: req.schema as any,
            objectName: req.objectName
          }).pipe(
            Effect.provide(modelLayer),
            Effect.mapError((e) => new LlmError({ model: req.model, message: e.message }))
          )
          const usage = {
            inputTokens: response.usage.inputTokens.total ?? 0,
            outputTokens: response.usage.outputTokens.total ?? 0
          }
          return { output: response.value as unknown, usage, latencyMs: Date.now() - started }
        })

      const readEntry = (path: string) =>
        Effect.tryPromise({ try: () => readFile(path, "utf8"), catch: () => "missing" as const }).pipe(
          Effect.flatMap((text) => Schema.decodeUnknownEffect(Schema.fromJsonString(CassetteEntry))(text)),
          Effect.option
        )

      const generate = <S extends Schema.Top>(req: LlmRequest<S>) =>
        Effect.gen(function* () {
          const key = cassetteKey(req)
          let output: unknown
          let usage: LlmUsage
          let latencyMs: number
          let model = req.model
          // Record mode reuses what is already recorded (unless RERECORD=1), so
          // an interrupted `pnpm record` resumes and nothing is paid for twice.
          const existing =
            mode === "record" && process.env.RERECORD !== "1"
              ? yield* readEntry(recordedPath(config.cassetteDir, req))
              : Option.none()
          if (Option.isSome(existing)) {
            output = existing.value.output
            usage = existing.value.usage
            latencyMs = existing.value.latencyMs
            model = existing.value.model
          } else if (mode === "live" || mode === "record") {
            const live = yield* callLive(req)
            output = live.output
            usage = live.usage
            latencyMs = live.latencyMs
            if (mode === "record") {
              const entry: CassetteEntry = {
                kind: "recorded",
                key,
                step: req.step,
                model: req.model,
                promptVersion: req.promptVersion,
                documentSha256: req.documentSha256,
                strategy: req.strategy ?? null,
                inputHash: inputHash(req),
                recordedAt: new Date().toISOString(),
                output,
                usage,
                latencyMs
              }
              const path = recordedPath(config.cassetteDir, req)
              yield* Effect.promise(async () => {
                await mkdir(dirname(path), { recursive: true })
                await writeFile(path, `${JSON.stringify(entry, null, 2)}\n`)
              })
            }
          } else {
            const entry = yield* readEntry(recordedPath(config.cassetteDir, req))
            if (Option.isNone(entry)) {
              return yield* new CassetteMiss({
                mode,
                key,
                message: `No recording of ${req.step} (${req.model}, ${req.promptVersion}) for this document. Replay only knows the recorded dataset; for new documents set ANTHROPIC_API_KEY and LLM_MODE=live (or record).`
              })
            }
            if (entry.value.inputHash !== undefined && entry.value.inputHash !== inputHash(req)) {
              yield* Effect.logWarning(
                `Replaying ${req.step} for ${req.documentSha256.slice(0, 12)}: the rendered input differs from the recording (OCR or rendering tools changed). Using the recording.`
              )
            }
            output = entry.value.output
            usage = entry.value.usage
            latencyMs = entry.value.latencyMs
            model = entry.value.model
          }
          const value = yield* decode(req, output)
          const cost = costUsd(model, usage.inputTokens, usage.outputTokens)
          return {
            value,
            model,
            promptVersion: req.promptVersion,
            usage,
            costUsd: cost,
            latencyMs,
            mode,
            inputPreview: preview(req),
            outputJson: JSON.stringify(output)
          } satisfies LlmResult<S["Type"]>
        }).pipe(
          Effect.withSpan(`llm.${req.step}`, {
            attributes: { model: req.model, promptVersion: req.promptVersion, mode, strategy: req.strategy ?? "" }
          })
        )

      return LlmGateway.of({ mode, generate: generate as LlmGateway["Service"]["generate"] })
    })
  )
}

export const redactedPresent = (o: Option.Option<Redacted.Redacted>) => Option.isSome(o)
