/**
 * Shared bits of `pnpm crm:setup` and `pnpm crm:verify`.
 *
 * CRM values are read from ~/.config/ai-demos/.env (never from the repo);
 * a value already in the environment wins. Without `--live` the scripts only
 * print what they would do and check that the variables exist.
 */
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import type { HttpClientError } from "effect/http"
import { parseEnv } from "../doctor.ts"

export type Target = "salesforce" | "dataverse"

export const aiDemosEnv = join(homedir(), ".config", "ai-demos", ".env")

export const loadAiDemosEnv = () => {
  if (!existsSync(aiDemosEnv)) return
  for (const [k, v] of Object.entries(parseEnv(readFileSync(aiDemosEnv, "utf8")))) {
    if (process.env[k] === undefined && v !== "") process.env[k] = v
  }
}

export const requiredVars: Record<Target, ReadonlyArray<string>> = {
  salesforce: ["SALESFORCE_INSTANCE_URL", "SALESFORCE_CLIENT_ID", "SALESFORCE_CLIENT_SECRET"],
  dataverse: [
    "DATAVERSE_URL",
    "DATAVERSE_ENV_NAME",
    "DATAVERSE_TENANT_ID",
    "DATAVERSE_CLIENT_ID",
    "DATAVERSE_CLIENT_SECRET"
  ]
}

export const parseArgs = (usage: string) => {
  const argv = process.argv.slice(2)
  const target = argv.find((a) => a === "salesforce" || a === "dataverse") as Target | undefined
  if (!target) {
    console.error(usage)
    process.exit(2)
  }
  const value = (name: string) => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return { target, live: argv.includes("--live"), flag: (name: string) => argv.includes(`--${name}`), value }
}

/** Names only: values are never printed. Exits when one is missing. */
export const checkVars = (target: Target) => {
  loadAiDemosEnv()
  const missing = requiredVars[target].filter((k) => !process.env[k])
  for (const k of requiredVars[target]) console.log(`${missing.includes(k) ? "✘" : "✔"} ${k}`)
  if (missing.length > 0) {
    console.error(`\nMissing in ${aiDemosEnv}: ${missing.join(", ")}. See the CRM checklist.`)
    process.exit(1)
  }
}

export const step = (text: string) => Console.log(`\n→ ${text}`)

/** The response body of a failed request (Dataverse and Salesforce explain what went wrong there). */
export const describeHttpError = (e: HttpClientError.HttpClientError) =>
  (e.response ? e.response.text : Effect.succeed("")).pipe(
    Effect.orElseSucceed(() => ""),
    Effect.map((body) => `${e.message}${body ? `\n${body.slice(0, 2000)}` : ""}`)
  )

/** Runs a script; a failed HTTP call prints the response body before the error. */
export const run = <A, E>(program: Effect.Effect<A, E, never>) =>
  program.pipe(
    Effect.tapError((e) =>
      typeof e === "object" && e !== null && (e as { _tag?: string })._tag === "HttpClientError"
        ? describeHttpError(e as unknown as HttpClientError.HttpClientError).pipe(Effect.flatMap(Console.error))
        : Effect.void
    ),
    NodeRuntime.runMain
  )

/** Runs the `sf` CLI as the admin alias; returns parsed `--json` output. */
export const sf = (args: ReadonlyArray<string>, cwd?: string) => {
  const r = spawnSync("sf", [...args, "--json"], { cwd, encoding: "utf8" })
  let out: { status?: number; result?: unknown; message?: string } = {}
  try {
    out = JSON.parse(r.stdout)
  } catch {
    throw new Error(`sf ${args.join(" ")} failed: ${r.stderr || r.stdout}`)
  }
  if (r.status !== 0 || (out.status ?? 0) !== 0) throw new Error(`sf ${args.join(" ")}: ${out.message ?? r.stderr}`)
  return out.result
}

export const SF_ALIAS = "demo"
