/**
 * The evals page against whatever reports the repo holds: the key-free OCR
 * report always exists; strategy reports only after `pnpm record` and
 * `pnpm eval:all` (synthetic ones are never served).
 */
import type { EvalReport } from "@claim-intake/domain"
import { expect, test } from "@playwright/test"
import { collectErrors, shots, usePreferences } from "./support.ts"

test.beforeEach(async ({ page }) => {
  await usePreferences(page, { user: "hanne", theme: "light" })
})

test("the OCR report, and the strategies or their empty state", async ({ page }) => {
  const errors = collectErrors(page)
  const reports: ReadonlyArray<EvalReport> = await (await page.request.get("/v1/evals")).json()
  const strategies = reports.filter((r) => r.kind === "strategy")

  await page.goto("/evals")
  await expect(page.getByRole("heading", { level: 1, name: "Evaluation" })).toBeVisible()
  await expect(page.getByTestId("ocr-report")).toContainText("Evidence boxes without a model")
  await expect(page.getByTestId("ocr-report")).toContainText("Degraded scans and photos")

  if (strategies.length === 0) {
    await expect(page.getByTestId("evals-empty")).toContainText(
      "No eval runs yet — run pnpm record then pnpm eval:all."
    )
  } else {
    await expect(page.locator("table.compare tbody tr")).toHaveCount(strategies.length)
    await expect(page.locator(".confusion thead")).toContainText("Triage (not a claim)")
    await expect(page.locator(".confusion-legend")).toContainText("wrong auto-approve")
  }
  await page.screenshot({ path: `${shots}/evals.png`, fullPage: true })
  expect(errors).toEqual([])
})
