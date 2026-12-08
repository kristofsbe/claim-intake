import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Config, Context, Effect, Layer, Option, Redacted } from "effect"

export const LlmMode = ["live", "replay", "record", "fake"] as const
export type LlmMode = (typeof LlmMode)[number]

/**
 * LLM_MODE when set; otherwise `replay` if real recordings exist and `fake`
 * (synthetic outputs) if not, so a first `docker compose up` works without a
 * key and without recordings.
 */
export const resolveLlmMode = (raw: string, cassetteDir: string): LlmMode => {
  const value = raw.trim()
  if ((LlmMode as ReadonlyArray<string>).includes(value)) return value as LlmMode
  if (value !== "") throw new Error(`LLM_MODE must be one of ${LlmMode.join(", ")}, got "${value}"`)
  const recorded = join(cassetteDir, "recorded")
  return existsSync(recorded) && readdirSync(recorded).length > 0 ? "replay" : "fake"
}

export interface Timers {
  /** Reminder to the handler after this many ms of waiting. */
  readonly reminderMs: number
  /** Escalation to the warranty manager after this many ms. */
  readonly escalationMs: number
  /** Marked stale (never auto-decided) after this many ms. */
  readonly staleMs: number
}

export const productionTimers: Timers = {
  reminderMs: 24 * 3600_000,
  escalationMs: 72 * 3600_000,
  staleMs: 5 * 24 * 3600_000
}

export const demoTimers: Timers = { reminderMs: 30_000, escalationMs: 90_000, staleMs: 180_000 }

/** Repository root, resolved from this file so scripts work from any cwd. */
export const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url))

export class AppConfig extends Context.Service<
  AppConfig,
  {
    readonly port: number
    readonly databaseUrl: Redacted.Redacted
    readonly llmMode: LlmMode
    readonly demoMode: boolean
    readonly timers: Timers
    readonly anthropicApiKey: Option.Option<Redacted.Redacted>
    readonly extractionStrategy: "A" | "B" | "C"
    readonly dataDir: string
    readonly storageDir: string
    readonly cassetteDir: string
    readonly smtpHost: string
    readonly smtpPort: number
    readonly mailpitApiUrl: string
    readonly publicUrl: string
    readonly crmAdapter: "postgres" | "dataverse" | "salesforce"
    readonly reportsDir: string
  }
>()("claim-intake/config/AppConfig") {
  static readonly layer = Layer.effect(
    AppConfig,
    Effect.gen(function* () {
      const demoMode = yield* Config.Boolean("DEMO_MODE").pipe(Config.withDefault(true))
      return AppConfig.of({
        port: yield* Config.Port("PORT").pipe(Config.withDefault(8200)),
        databaseUrl: yield* Config.Redacted("DATABASE_URL").pipe(
          Config.withDefault(Redacted.make("postgres://claims:claims@localhost:5442/claims"))
        ),
        llmMode: yield* Config.String("LLM_MODE").pipe(
          Config.withDefault(""),
          Config.map((raw) => resolveLlmMode(raw, `${repoRoot}cassettes`))
        ),
        demoMode,
        timers: demoMode ? demoTimers : productionTimers,
        anthropicApiKey: yield* Config.option(Config.Redacted("ANTHROPIC_API_KEY")),
        extractionStrategy: yield* Config.Literals(["A", "B", "C"] as const, "EXTRACTION_STRATEGY").pipe(
          Config.withDefault("B" as const)
        ),
        dataDir: `${repoRoot}data`,
        storageDir: yield* Config.String("STORAGE_DIR").pipe(Config.withDefault(`${repoRoot}var/storage`)),
        cassetteDir: yield* Config.String("CASSETTE_DIR").pipe(Config.withDefault(`${repoRoot}cassettes`)),
        smtpHost: yield* Config.String("SMTP_HOST").pipe(Config.withDefault("localhost")),
        smtpPort: yield* Config.Port("SMTP_PORT").pipe(Config.withDefault(1225)),
        mailpitApiUrl: yield* Config.String("MAILPIT_API_URL").pipe(Config.withDefault("http://localhost:8225")),
        publicUrl: yield* Config.String("PUBLIC_URL").pipe(Config.withDefault("http://localhost:3200")),
        crmAdapter: yield* Config.Literals(["postgres", "dataverse", "salesforce"] as const, "CRM_ADAPTER").pipe(
          Config.withDefault("postgres" as const)
        ),
        reportsDir: yield* Config.String("EVAL_REPORTS_DIR").pipe(
          Config.withDefault(`${repoRoot}packages/evals/reports`)
        )
      })
    })
  )

  static readonly test = (overrides: Partial<AppConfig["Service"]> = {}) =>
    Layer.succeed(AppConfig)(
      AppConfig.of({
        port: 0,
        databaseUrl: Redacted.make("postgres://claims:claims@localhost:5442/claims_test"),
        llmMode: "fake",
        demoMode: true,
        timers: demoTimers,
        anthropicApiKey: Option.none(),
        extractionStrategy: "B",
        dataDir: `${repoRoot}data`,
        storageDir: `${repoRoot}var/test-storage`,
        cassetteDir: `${repoRoot}cassettes`,
        smtpHost: process.env.SMTP_HOST ?? "localhost",
        smtpPort: Number(process.env.SMTP_PORT ?? 1225),
        mailpitApiUrl: process.env.MAILPIT_API_URL ?? "http://localhost:8225",
        publicUrl: "http://localhost:3200",
        crmAdapter: "postgres",
        reportsDir: `${repoRoot}packages/evals/reports`,
        ...overrides
      })
    )
}
