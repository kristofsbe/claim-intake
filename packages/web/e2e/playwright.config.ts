import { defineConfig, devices } from "@playwright/test"

// By default: starts (or reuses) the stub API on 8280 and Vite on 3200.
// Against the real stack: E2E_BASE_URL (the web app) and E2E_API_URL (the
// API), e.g. E2E_BASE_URL=http://localhost:3200 E2E_API_URL=http://localhost:8200
// with Vite started as `API_URL=http://localhost:8200 pnpm dev`.
const external = process.env.E2E_BASE_URL !== undefined

export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  // The flows run against live timers (a simulated or real workflow); one retry
  // absorbs a rare slow start. A test that only passes on retry is reported as flaky.
  retries: 1,
  reporter: "list",
  outputDir: "/tmp/claim-intake-ui-full/test-results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3200",
    viewport: { width: 1440, height: 900 }
  },
  webServer: external
    ? []
    : [
        {
          command: "node dev/stub-api.ts",
          url: "http://localhost:8280/health",
          reuseExistingServer: true,
          cwd: ".."
        },
        { command: "npx vite", url: "http://localhost:3200", reuseExistingServer: true, cwd: ".." }
      ]
})
