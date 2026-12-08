import { readFileSync } from "node:fs"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import { repoRoot } from "../../src/config/AppConfig.ts"
import { cassetteKey, imageContentHash, inputHash, type LlmRequest } from "../../src/llm/LlmGateway.ts"

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc = (b: Uint8Array) => {
  let c = 0xffffffff
  for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length)
  const v = new DataView(out.buffer)
  v.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)))
  return out
}
/** A 2×1 grey PNG, optionally with a timestamp text chunk. */
const png = (pixels: Array<number>, text?: string) => {
  const ihdr = new Uint8Array([0, 0, 0, 2, 0, 0, 0, 1, 8, 0, 0, 0, 0])
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)]
  if (text) parts.push(chunk("tEXt", new TextEncoder().encode(`date:modify\0${text}`)))
  parts.push(chunk("IDAT", deflateSync(new Uint8Array([0, ...pixels]))), chunk("IEND", new Uint8Array()))
  return new Uint8Array(Buffer.concat(parts))
}

const req = (image: Uint8Array): LlmRequest<typeof Schema.String> => ({
  step: "classify",
  provider: "anthropic",
  model: "claude-haiku-5-5",
  promptVersion: "v1",
  system: "sys",
  content: [{ type: "image", mediaType: "image/png", data: image }],
  schema: Schema.String,
  objectName: "x",
  maxTokens: 10,
  documentSha256: "abc"
})

describe("cassette keys", () => {
  it("ignore PNG metadata but not pixels", () => {
    const a = png([10, 20], "2026-12-08T03:00:00")
    const b = png([10, 20], "2026-12-08T04:00:00")
    const c = png([10, 21], "2026-12-08T03:00:00")
    expect(imageContentHash(a)).toBe(imageContentHash(b))
    expect(imageContentHash(a)).not.toBe(imageContentHash(c))
    expect(inputHash(req(a))).toBe(inputHash(req(b)))
    expect(inputHash(req(a))).not.toBe(inputHash(req(c)))
  })

  it("depend on model, prompt version, step, strategy and document, not on rendering details", () => {
    const a = png([1, 2])
    const k = cassetteKey(req(a))
    expect(cassetteKey({ ...req(a), promptVersion: "v2" })).not.toBe(k)
    expect(cassetteKey({ ...req(a), model: "claude-sonnet-5-5" })).not.toBe(k)
    expect(cassetteKey({ ...req(a), documentSha256: "def" })).not.toBe(k)
    expect(cassetteKey({ ...req(a), strategy: "A" })).not.toBe(k)
    // Same document, slightly different OCR/pixels on another machine: same key.
    expect(cassetteKey(req(png([1, 3])))).toBe(k)
  })

  it("hash non-PNG images by their bytes", () => {
    const jpg = readFileSync(join(repoRoot, "data/documents/doc-004.jpg"))
    expect(imageContentHash(new Uint8Array(jpg))).toHaveLength(64)
  })
})
