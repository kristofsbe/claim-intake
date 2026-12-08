import { describe, expect, it } from "@effect/vitest"
import { resolveLlmMode } from "../src/config/AppConfig.ts"

describe("LLM mode", () => {
  it("defaults to replay; an explicit value wins; anything else is an error", () => {
    expect(resolveLlmMode("")).toBe("replay")
    expect(resolveLlmMode(" live ")).toBe("live")
    expect(() => resolveLlmMode("fake")).toThrow()
  })
})
