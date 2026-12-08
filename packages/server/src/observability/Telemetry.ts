/**
 * Traces to Langfuse (self-hosted v3) over OTLP/HTTP, using Effect's built-in
 * OTLP exporter. Enabled when OTEL_TRACES_EXPORTER=otlp and Langfuse keys are
 * set; otherwise tracing stays in-process (no exporter).
 *
 * AI call spans carry `langfuse.observation.input` / `.output` attributes
 * (set in Pipeline) so Langfuse shows the prompt and the response.
 */
import { Config, Effect, Layer, Option, Redacted } from "effect"
import { FetchHttpClient } from "effect/http"
import { OtlpSerialization, OtlpTracer } from "effect/observability"

export const TelemetryLive = Layer.unwrap(
  Effect.gen(function* () {
    const exporter = yield* Config.String("OTEL_TRACES_EXPORTER").pipe(Config.withDefault("none"))
    const host = yield* Config.String("LANGFUSE_HOST").pipe(Config.withDefault("http://localhost:3201"))
    const publicKey = yield* Config.option(Config.String("LANGFUSE_PUBLIC_KEY"))
    const secretKey = yield* Config.option(Config.Redacted("LANGFUSE_SECRET_KEY"))
    if (exporter !== "otlp" || Option.isNone(publicKey) || Option.isNone(secretKey)) return Layer.empty
    const basic = Buffer.from(`${publicKey.value}:${Redacted.value(secretKey.value)}`).toString("base64")
    return OtlpTracer.layer({
      url: `${host}/api/public/otel/v1/traces`,
      headers: { authorization: `Basic ${basic}` },
      resource: { serviceName: "claim-intake", serviceVersion: "0.1.0" },
      exportInterval: "2 seconds"
    }).pipe(Layer.provide(OtlpSerialization.layerJson), Layer.provide(FetchHttpClient.layer))
  })
)
