import { execFileSync } from "node:child_process"
import { describe, expect, it } from "@effect/vitest"

describe("tesseract install", () => {
  it("has nld, fra and eng language data", () => {
    const out = execFileSync("tesseract", ["--list-langs"], { encoding: "utf8" })
    for (const lang of ["nld", "fra", "eng"]) expect(out).toContain(lang)
  })
})
