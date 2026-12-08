import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { resolveLlmMode } from "../src/config/AppConfig.ts"

describe("LLM mode default", () => {
  it("is fake without recordings and replay with them; an explicit value wins", () => {
    const dir = mkdtempSync(join(tmpdir(), "cassettes-"))
    expect(resolveLlmMode("", dir)).toBe("fake")
    mkdirSync(join(dir, "recorded", "extract"), { recursive: true })
    writeFileSync(join(dir, "recorded", "extract", "x.json"), "{}")
    expect(resolveLlmMode("", dir)).toBe("replay")
    expect(resolveLlmMode("live", dir)).toBe("live")
    expect(() => resolveLlmMode("bogus", dir)).toThrow()
  })
})
