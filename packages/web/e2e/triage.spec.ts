/**
 * Triage: a document the model classifies as not a claim waits for a person,
 * who closes it as not a claim or sends it on as a claim.
 */
import { expect, test } from "@playwright/test"
import { chooseFiles, collectErrors, documentFile, shots, usePreferences, waitUntilDone } from "./support.ts"

test.beforeEach(async ({ page }) => {
  await usePreferences(page, { user: "hanne", theme: "light" })
})

/** Uploads a non-claim and waits for the triage wait; returns its upload card. */
const uploadNonClaim = async (page: import("@playwright/test").Page, name: string) => {
  await page.goto("/upload")
  await chooseFiles(page, [documentFile(name)])
  const card = page.getByTestId("upload").filter({ hasText: name })
  await waitUntilDone(card)
  // Extraction and validation wait for the person's answer.
  await expect(card.locator(".step-label").last()).toHaveText("Waiting for triage")
  await expect(card.locator('.step[data-step="extracting"]')).toHaveClass(/step-pending/)
  await card.getByTestId("open-claim").click()
  await expect(page.getByTestId("state")).toContainText("Waiting for triage")
}

test("an invoice waits for triage; “Not a claim” closes it", async ({ page }) => {
  const errors = collectErrors(page)
  await uploadNonClaim(page, "doc-036.pdf")

  await expect(page.getByTestId("triage")).toContainText("Classified as invoice")
  await expect(page.getByTestId("triage")).toContainText("probably not a claim")
  await expect(page.locator(".timeline")).toContainText(/Classified as invoice/i)
  // Exactly the two triage actions: no approve, reject, request info or corrections.
  const actions = page.locator(".actions .button")
  await expect(actions).toHaveText(["Process as claim", "Not a claim"])
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/triage.png` })

  await page.getByRole("button", { name: "Not a claim", exact: true }).click()
  await expect(page.getByTestId("notice")).toContainText("Closed as not a claim by Hanne.")
  await expect(page.getByTestId("state")).toHaveText("Not a claim")
  await expect(page.locator(".actions")).toHaveCount(0)

  await page.goto("/?state=closed")
  await expect(page.locator("tr", { hasText: "doc-036.pdf" })).toContainText("Not a claim")
  expect(errors).toEqual([])
})

test("“Process as claim” sends a non-claim on to extraction", async ({ page }) => {
  const errors = collectErrors(page)
  // doc-040: an unrelated letter.
  await uploadNonClaim(page, "doc-040.pdf")
  await page.getByRole("button", { name: "Process as claim" }).click()
  await expect(page.getByTestId("notice")).toContainText("Processed as a claim by Hanne")
  // The workflow continues past triage to extraction. (Fake LLM mode has no
  // synthetic extraction for documents that aren't claims, so in this mode
  // the claim then fails at the extract step.)
  await expect(page.locator(".timeline")).toContainText("Hanne sent it on as a claim")
  await expect(page.getByTestId("state")).not.toContainText("Waiting for triage")
  await expect(page.locator(".timeline")).toContainText(/extract/i)
  expect(errors).toEqual([])
})
