/**
 * The shell (LLM-mode badge, theme, not-found), screenshots of every screen
 * in both themes (/tmp/claim-intake-e2e/<screen>-<theme>.png), and Play demo.
 */
import { expect, test } from "@playwright/test"
import { collectErrors, shots, uploadAndOpen, usePreferences } from "./support.ts"

test("the header says the LLM is fake; the theme persists; unknown addresses", async ({ page }) => {
  const errors = collectErrors(page)
  await usePreferences(page, { user: "hanne", theme: "light" })
  await page.goto("/")
  await expect(page.getByTestId("llm-mode")).toHaveText("fake LLM · synthetic outputs")

  await page.getByRole("button", { name: "Dark theme" }).click()
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "dark")
  await page.reload()
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "dark")

  await page.goto("/nope/nothing")
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible()
  await page.getByRole("button", { name: "Back to all claims" }).click()
  await expect(page).toHaveURL(/\/$/)
  await page.goto("/claims/clm-missing")
  await expect(page.getByRole("alert")).toContainText("This claim doesn't exist.")
  expect(errors.filter((e) => !/404/.test(e))).toEqual([])
})

test("every screen in the light and the dark theme", async ({ page }) => {
  const errors = collectErrors(page)
  await usePreferences(page, { user: "hanne", theme: "light" })
  // doc-019: a serial number that isn't registered: a review.
  await uploadAndOpen(page, "doc-019.pdf")
  const claim = page.url()

  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(
      (t) => localStorage.setItem("claim-intake/preferences", JSON.stringify({ user: "hanne", theme: t })),
      theme
    )
    const shot = async (name: string) => {
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${shots}/${name}-${theme}.png` })
    }
    await page.goto("/")
    await expect(page.locator(".app")).toHaveAttribute("data-theme", theme)
    await expect(page.locator("table.claims tbody tr").first()).toBeVisible()
    await shot("01-claims")

    await page.goto(claim)
    await expect(page.locator(".page-frame img")).toBeVisible()
    await page.locator('.field[data-path="serialNumber"]').click()
    await shot("02-review")
    await page.getByRole("button", { name: "Reject" }).click()
    await page.getByTestId("reason").fill("The serial number isn't registered to this site.")
    await shot("03-reject-dialog")
    await page.keyboard.press("Escape")

    await page.goto("/upload")
    await shot("04-upload")
    await page.goto("/evals")
    await expect(page.getByTestId("ocr-report")).toBeVisible()
    await shot("05-evals")
    await page.goto("/ground-truth")
    await expect(page.locator("table.gt-table tbody tr").first()).toBeVisible()
    await shot("06-ground-truth")
    await page.goto("/ground-truth/doc-004")
    await expect(page.locator(".page-frame img")).toBeVisible()
    await shot("07-ground-truth-document")
  }
  expect(errors).toEqual([])
})

test("Play demo queues the demo documents and shows them arriving in the list", async ({ page }) => {
  await usePreferences(page, { user: "hanne", theme: "light" })
  await page.goto("/evals")
  const before = (await (await page.request.get("/v1/claims")).json()).length
  await page.getByRole("button", { name: "Play demo" }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole("status")).toContainText("Demo started")
  await expect.poll(() => page.locator("table.claims tbody tr").count(), { timeout: 60_000 }).toBeGreaterThan(before)
})
