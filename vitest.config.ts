import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    projects: [
      { test: { name: "domain", include: ["packages/domain/test/**/*.test.ts"] } },
      {
        test: {
          name: "server",
          include: ["packages/server/test/**/*.test.ts"],
          testTimeout: 30_000,
          hookTimeout: 60_000
        }
      },
      { test: { name: "evals", include: ["packages/evals/test/**/*.test.ts"] } },
      { test: { name: "generator", include: ["packages/generator/test/**/*.test.ts"] } }
    ]
  }
})
