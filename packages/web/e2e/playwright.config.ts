import { defineConfig, devices } from "@playwright/test"
import { E2E_PORT } from "./server.ts"

// Runs against the real server in fake LLM mode: `server.ts` builds the app,
// creates a fresh `claims_e2e` database and starts the server, which serves
// the built app. Fake mode knows each dataset document by its SHA-256, so a
// document can be uploaded once per run: every test uses its own documents,
// and a retry would only find duplicates, so there are none.
export default defineConfig({
  testDir: ".",
  globalSetup: "./server.ts",
  timeout: 120_000,
  expect: { timeout: 30_000 },
  workers: 1,
  retries: 0,
  reporter: "list",
  outputDir: "/tmp/claim-intake-e2e/test-results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${E2E_PORT}`,
    viewport: { width: 1440, height: 900 }
  }
})
