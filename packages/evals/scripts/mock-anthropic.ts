/**
 * A local stand-in for the Anthropic Messages API, for testing the
 * live/record/replay plumbing without a key or money:
 *
 *   node packages/evals/scripts/mock-anthropic.ts [port]
 *   ANTHROPIC_API_KEY=test CLAIM_INTAKE_ANTHROPIC_URL=http://localhost:8292 pnpm record ...
 *
 * It checks the request shape the app depends on (model, max_tokens,
 * structured output schema, image blocks) and answers with schema-valid JSON:
 * for extraction from OCR text it returns the ground truth of the dataset
 * document whose serial or invoice number appears in the text, otherwise a
 * generic claim. GET /__requests lists what it received.
 *
 * Its answers are NOT model outputs; never use them as results.
 */

import { readdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { emptyClaim, type GroundTruth } from "@claim-intake/domain"
import { toModelClaim } from "@claim-intake/server/llm/Prompts"

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))
const docsDir = join(repoRoot, "data", "documents")
const truths: Array<GroundTruth> = readdirSync(docsDir)
  .filter((f) => f.endsWith(".truth.json"))
  .map((f) => JSON.parse(readFileSync(join(docsDir, f), "utf8")) as GroundTruth)

interface ContentBlock {
  readonly type: string
  readonly text?: string
  readonly source?: { readonly type: string; readonly media_type: string; readonly data: string }
}

const received: Array<{ model: string; kind: string; images: number; textChars: number; problems: Array<string> }> = []

const answer = (system: string, blocks: ReadonlyArray<ContentBlock>) => {
  const text = blocks.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n")
  if (system.includes("You classify")) {
    return { documentType: "claim_form", confidence: 0.9, reason: "Mock classification." }
  }
  const match = truths.find(
    (t) =>
      t.values !== null &&
      ((t.values.serialNumber !== null && text.includes(t.values.serialNumber)) ||
        (t.values.invoiceNumber !== null && text.includes(t.values.invoiceNumber)))
  )
  return {
    claim: toModelClaim(match?.values ?? { ...emptyClaim, submitterName: "Mock Submitter", totalAmount: 100 }),
    uncertainFields: []
  }
}

export const startMock = (port: number) => {
  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/__requests") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(received))
      return
    }
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.startsWith("/v1/messages")) {
        res.writeHead(404).end()
        return
      }
      const payload = JSON.parse(body) as {
        model: string
        max_tokens?: number
        system?: string | Array<{ text: string }>
        messages: Array<{ role: string; content: string | Array<ContentBlock> }>
        output_config?: { format?: { type: string; schema?: unknown }; effort?: string }
        tools?: Array<{ name: string }>
      }
      const problems: Array<string> = []
      if (!req.headers["x-api-key"]) problems.push("missing x-api-key")
      if (!req.headers["anthropic-version"]) problems.push("missing anthropic-version")
      if (!payload.max_tokens) problems.push("missing max_tokens")
      const structured = payload.output_config?.format?.type === "json_schema"
      if (!structured && !payload.tools?.length) problems.push("no structured output schema")
      const system =
        typeof payload.system === "string" ? payload.system : (payload.system ?? []).map((s) => s.text).join("\n")
      const blocks = payload.messages.flatMap((m) =>
        typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content
      )
      const images = blocks.filter((b) => b.type === "image").length
      received.push({
        model: payload.model,
        kind: system.includes("You classify") ? "classify" : "extract",
        images,
        textChars: blocks.reduce((n, b) => n + (b.text?.length ?? 0), 0),
        problems
      })
      if (problems.length > 0) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(
          JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: problems.join("; ") } })
        )
        return
      }
      const json = answer(system, blocks)
      const content = structured
        ? [{ type: "text", text: JSON.stringify(json) }]
        : [{ type: "tool_use", id: "toolu_mock", name: payload.tools![0]!.name, input: json }]
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: `msg_mock_${received.length}`,
          type: "message",
          role: "assistant",
          model: payload.model,
          content,
          stop_reason: structured ? "end_turn" : "tool_use",
          stop_sequence: null,
          usage: {
            input_tokens: 1000 + images * 1500,
            output_tokens: 300,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0
          }
        })
      )
    })
  })
  server.listen(port)
  return server
}

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 8292)
  startMock(port)
  console.log(`Mock Anthropic API on http://localhost:${port} (not a model; for plumbing tests only)`)
}
