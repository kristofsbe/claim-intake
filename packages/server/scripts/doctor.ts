/**
 * `pnpm doctor`: checks that everything the morning session needs is in
 * place, without spending money. It
 *
 * 1. copies ANTHROPIC_API_KEY / OPENROUTER_API_KEY from ~/.config/ai-demos/.env
 *    into the repo's git-ignored .env (never printing them),
 * 2. validates the Anthropic key with a free GET /v1/models call and checks
 *    the two models the app uses are available (OpenRouter likewise, if set),
 * 3. checks the OCR tools, the dataset, the cassettes, Postgres, Mailpit and
 *    Langfuse, and prints what `pnpm record` will cost.
 *
 * Exit code 0 when everything needed for recording is OK.
 * Flags: --no-copy (don't touch .env), --source <path> (other key file),
 * --dotenv <path> (the repo .env to read and write).
 * ANTHROPIC_BASE_URL / OPENROUTER_BASE_URL override the API hosts (tests).
 */
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createConnection } from "node:net"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))
const args = process.argv.slice(2)
const flag = (name: string) => args.includes(`--${name}`)
const option = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

type Status = "ok" | "warn" | "fail"
const results: Array<{ status: Status; check: string; detail: string; required: boolean }> = []
const report = (status: Status, check: string, detail: string, required = true) => {
  results.push({ status, check, detail, required })
  const icon = status === "ok" ? "✔" : status === "warn" ? "!" : "✘"
  console.log(`${icon} ${check.padEnd(28)} ${detail}`)
}

export const parseEnv = (text: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (!m) continue
    out[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, "$2")
  }
  return out
}

/** Replaces or appends KEY=value lines, keeping everything else in the file. */
export const mergeEnv = (existing: string, updates: Record<string, string>): string => {
  const lines = existing === "" ? [] : existing.replace(/\n$/, "").split("\n")
  for (const [key, value] of Object.entries(updates)) {
    const i = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*=`).test(l))
    if (i >= 0) lines[i] = `${key}=${value}`
    else lines.push(`${key}=${value}`)
  }
  return `${lines.join("\n")}\n`
}

const mask = (key: string) => `…${key.slice(-4)} (${key.length} chars)`

const tcp = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const s = createConnection({ host, port })
    s.setTimeout(1500)
    s.on("connect", () => {
      s.end()
      resolve(true)
    })
    s.on("timeout", () => {
      s.destroy()
      resolve(false)
    })
    s.on("error", () => resolve(false))
  })

const main = async () => {
  console.log("claim-intake doctor\n")

  // 1. Keys -----------------------------------------------------------------
  const source = option("source") ?? join(homedir(), ".config", "ai-demos", ".env")
  const repoEnvPath = option("dotenv") ?? join(repoRoot, ".env")
  const sourceEnv = existsSync(source) ? parseEnv(readFileSync(source, "utf8")) : {}
  const repoEnvText = existsSync(repoEnvPath) ? readFileSync(repoEnvPath, "utf8") : ""
  const repoEnv = parseEnv(repoEnvText)
  if (!existsSync(source)) report("warn", "key source", `${source} not found`, false)
  const anthropicKey = process.env.ANTHROPIC_API_KEY || sourceEnv.ANTHROPIC_API_KEY || repoEnv.ANTHROPIC_API_KEY || ""
  const openrouterKey =
    process.env.OPENROUTER_API_KEY || sourceEnv.OPENROUTER_API_KEY || repoEnv.OPENROUTER_API_KEY || ""

  if (!flag("no-copy") && (sourceEnv.ANTHROPIC_API_KEY || sourceEnv.OPENROUTER_API_KEY)) {
    const updates: Record<string, string> = {}
    if (sourceEnv.ANTHROPIC_API_KEY) updates.ANTHROPIC_API_KEY = sourceEnv.ANTHROPIC_API_KEY
    if (sourceEnv.OPENROUTER_API_KEY) updates.OPENROUTER_API_KEY = sourceEnv.OPENROUTER_API_KEY
    const base =
      repoEnvText ||
      (existsSync(join(repoRoot, ".env.example")) ? readFileSync(join(repoRoot, ".env.example"), "utf8") : "")
    writeFileSync(repoEnvPath, mergeEnv(base, updates), { mode: 0o600 })
    report("ok", ".env", `copied ${Object.keys(updates).join(", ")} from ${source}`)
  }

  // 2. Validate keys (free endpoints) ---------------------------------------
  if (anthropicKey === "") {
    report("fail", "Anthropic key", "ANTHROPIC_API_KEY not set (put it in ~/.config/ai-demos/.env)")
  } else {
    const base = process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com"
    try {
      const res = await fetch(`${base}/v1/models?limit=100`, {
        headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01" }
      })
      if (res.status === 401 || res.status === 403) {
        report("fail", "Anthropic key", `rejected (${res.status}) for key ${mask(anthropicKey)}`)
      } else if (!res.ok) {
        report("fail", "Anthropic key", `GET /v1/models returned ${res.status}`)
      } else {
        const body = (await res.json()) as { data?: Array<{ id: string }> }
        const ids = new Set((body.data ?? []).map((m) => m.id))
        const missing = ["claude-sonnet-5-5", "claude-haiku-5-5"].filter((m) => !ids.has(m))
        report(
          missing.length ? "fail" : "ok",
          "Anthropic key",
          missing.length
            ? `valid, but models not available: ${missing.join(", ")}`
            : `valid ${mask(anthropicKey)}; sonnet-5-5 and haiku-5-5 available`
        )
      }
    } catch (e) {
      report("fail", "Anthropic key", `could not reach ${base}: ${(e as Error).message}`)
    }
  }
  if (openrouterKey === "") {
    report("warn", "OpenRouter key", "not set; strategy D (Gemini) will be skipped", false)
  } else {
    const base = process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai"
    try {
      const res = await fetch(`${base}/api/v1/key`, { headers: { authorization: `Bearer ${openrouterKey}` } })
      report(
        res.ok ? "ok" : "warn",
        "OpenRouter key",
        res.ok ? `valid ${mask(openrouterKey)}` : `rejected (${res.status}); strategy D will fail`,
        false
      )
    } catch (e) {
      report("warn", "OpenRouter key", `could not reach ${base}: ${(e as Error).message}`, false)
    }
  }

  // 3. Tools ------------------------------------------------------------------
  try {
    const langs = execFileSync("tesseract", ["--list-langs"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    const missing = ["nld", "fra", "eng"].filter((l) => !langs.split(/\s+/).includes(l))
    report(
      missing.length ? "fail" : "ok",
      "tesseract",
      missing.length ? `missing languages: ${missing.join(", ")}` : "nld+fra+eng"
    )
  } catch {
    report("fail", "tesseract", "not installed")
  }
  for (const [tool, argv] of [
    ["pdftoppm", ["-v"]],
    ["magick", ["-version"]]
  ] as const) {
    try {
      execFileSync(tool, [...argv], { stdio: "ignore" })
      report("ok", tool, "found")
    } catch {
      report("fail", tool, "not installed")
    }
  }

  // 4. Dataset and cassettes ------------------------------------------------
  const metaPath = join(repoRoot, "data", "documents", "meta.json")
  let claimDocs = 0
  let totalDocs = 0
  if (existsSync(metaPath)) {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as {
      documents: Array<{ truth: string }>
      reviewed_by_human: boolean
    }
    totalDocs = meta.documents.length
    for (const d of meta.documents) {
      const t = JSON.parse(readFileSync(join(repoRoot, "data", "documents", d.truth), "utf8")) as {
        documentType: string
      }
      if (t.documentType === "claim_form" || t.documentType === "letter_claim") claimDocs++
    }
    report(
      "ok",
      "dataset",
      `${totalDocs} documents (${claimDocs} claims)${meta.reviewed_by_human ? "" : "; ground truth not yet reviewed by a human"}`
    )
  } else {
    report("fail", "dataset", "data/documents/meta.json missing (pnpm generate)")
  }
  const count = (dir: string): number =>
    existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true }).reduce(
          (n, e) => n + (e.isDirectory() ? count(join(dir, e.name)) : e.name.endsWith(".json") ? 1 : 0),
          0
        )
      : 0
  const recorded = count(join(repoRoot, "cassettes", "recorded"))
  const synthetic = count(join(repoRoot, "cassettes", "synthetic"))
  report(recorded > 0 ? "ok" : "warn", "cassettes", `${recorded} recorded, ${synthetic} synthetic`, false)

  // 5. Services -------------------------------------------------------------
  report((await tcp("localhost", 5442)) ? "ok" : "warn", "postgres :5442", "docker compose up -d", false)
  report((await tcp("localhost", 1225)) ? "ok" : "warn", "mailpit :1225", "docker compose up -d", false)
  report(
    (await tcp("localhost", 3201)) ? "ok" : "warn",
    "langfuse :3201",
    "optional: docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d",
    false
  )

  // 6. Cost estimate ----------------------------------------------------------
  // Per claim document: classify (Haiku, ~2.3k in / 0.1k out) + A (Sonnet vision ~3k–5k in / 0.8k out)
  // + B (Haiku text ~2.5k in / 0.8k out) + C (Sonnet text ~2.5k in / 0.8k out). Non-claims: classify only.
  const classify = (2300 * 0.1 + 100 * 0.5) / 1e6
  const a = (4600 * 2 + 800 * 10) / 1e6
  const b = (2500 * 0.1 + 800 * 0.5) / 1e6
  const c = (2500 * 2 + 800 * 10) / 1e6
  // Classification is recorded once and reused by every strategy.
  const perRun = totalDocs * classify + claimDocs * (a + b + c)
  console.log(
    `\nEstimated cost of \`pnpm record\` (A+B+C on ${totalDocs} docs): ~$${perRun.toFixed(2)} (budget $20). \`pnpm eval:all\` then replays for free.`
  )

  const failed = results.filter((r) => r.status === "fail" && r.required)
  console.log(
    failed.length ? `\n${failed.length} required check(s) failed.` : "\nAll required checks passed. Next: pnpm record"
  )
  process.exitCode = failed.length ? 1 : 0
}

if (import.meta.main) await main()
