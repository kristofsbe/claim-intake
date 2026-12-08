import { defineConfig, devices } from "@playwright/test"

// Starts the stub API (8280) and the Vite dev server (3200), or reuses them
// when they are already running.
export default defineConfig({
  testDir: ".",
  timeout: 30_000,
  workers: 1,
  reporter: "list",
  outputDir: "/tmp/claim-intake-ui-spike/test-results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3200",
    viewport: { width: 1440, height: 900 }
  },
  webServer: [
    { command: "node dev/stub-api.ts", url: "http://localhost:8280/health", reuseExistingServer: true, cwd: ".." },
    { command: "npx vite", url: "http://localhost:3200", reuseExistingServer: true, cwd: ".." }
  ]
})
