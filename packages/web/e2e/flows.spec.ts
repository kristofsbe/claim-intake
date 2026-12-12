/**
 * The review flows against the real server (fake LLM mode): upload → live
 * progress → review screen → approve; four-eyes; request info; correcting a
 * field and re-running validation. Each test uploads its own dataset
 * documents (see `data/documents/*.truth.json`), avoiding the "Play demo"
 * ones, which `screens.spec.ts` plays.
 */
import { expect, test } from "@playwright/test"
import {
  chooseFiles,
  collectErrors,
  documentFile,
  shots,
  uploadAndOpen,
  usePreferences,
  waitUntilDone
} from "./support.ts"

test.beforeEach(async ({ page }) => {
  await usePreferences(page, { user: "hanne", theme: "light" })
})

test("upload → live progress → review screen with boxes → approve", async ({ page }) => {
  const errors = collectErrors(page)
  await page.goto("/upload")
  await expect(page.getByRole("heading", { level: 1, name: "Upload a claim" })).toBeVisible()

  // doc-006: €656, over the auto-approve limit, under four-eyes: a review.
  await chooseFiles(page, [documentFile("doc-006.pdf")])
  const card = page.getByTestId("upload").first()
  await expect(card).toContainText("doc-006.pdf")
  // The stepper follows the workflow while the claim is polled.
  await expect(card.locator(".stepper")).toBeVisible()
  await waitUntilDone(card)
  await expect(card.locator(".step-label").last()).toHaveText("Waiting for review")
  await expect(card.locator(".step-done")).toHaveCount(6)
  await page.screenshot({ path: `${shots}/upload-done.png` })

  // The review screen: the page with its evidence boxes.
  await card.getByTestId("open-claim").click()
  await expect(page).toHaveURL(/\/claims\/[^/]+$/)
  await expect(page.locator(".page-frame img")).toBeVisible()
  await expect.poll(() => page.locator(".page-frame .box").count()).toBeGreaterThan(5)

  // Clicking a field focuses its box and zooms the viewer to it; hovering links both ways.
  await page.locator('.field[data-path="totalAmount"]').click()
  const box = page.locator('.box[data-path="totalAmount"]')
  await expect(box).toHaveClass(/is-focused/)
  await expect(page.locator(".zoom-level")).not.toHaveText("100%")
  const viewer = page.getByTestId("viewer")
  await expect
    .poll(async () => {
      const v = await viewer.boundingBox()
      const b = await box.boundingBox()
      if (v === null || b === null) return false
      return b.y > v.y && b.y + b.height < v.y + v.height && b.x > v.x && b.x + b.width < v.x + v.width
    })
    .toBe(true)
  await page.getByRole("button", { name: "Fit" }).click()
  await expect(page.locator(".zoom-level")).toHaveText("100%")
  await page.locator('.field[data-path="serialNumber"]').hover()
  await expect(page.locator('.box[data-path="serialNumber"]')).toHaveClass(/is-hovered/)
  // Confidence and rule results are said in words, not only in colour.
  await expect(page.locator('.field[data-path="serialNumber"] .visually-hidden')).toHaveText(
    /confidence \d\.\d{2}, (high|medium|low)/
  )

  // Approve: a review decision with no four-eyes closes the claim.
  await expect(page.getByTestId("state")).toContainText("Waiting for review")
  await page.getByRole("button", { name: "Approve", exact: true }).click()
  await expect(page.getByTestId("notice")).toContainText("Claim approved by Hanne")
  await expect(page.getByTestId("notice")).toBeFocused()
  await expect(page.getByTestId("state")).toHaveText("Approved")
  await expect(page.locator(".timeline")).toContainText("Hanne")
  // A closed claim has no actions and no corrections.
  await expect(page.locator(".actions")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
  expect(errors).toEqual([])
})

test("four-eyes: Hanne approves, is refused the second approval, Mathieu closes it", async ({ page }) => {
  const errors = collectErrors(page)
  // doc-015: €1,615, all rules pass; above €1,500 an approval needs a manager's second approval.
  await uploadAndOpen(page, "doc-015.pdf")
  const state = page.getByTestId("state")
  const approve = page.getByRole("button", { name: "Approve", exact: true })
  await expect(state).toContainText("Waiting for review")
  await expect(page.getByText("Four-eyes applies")).toBeVisible()
  await expect(page.locator(".action-hint")).toContainText("Approving starts four-eyes")

  await approve.click()
  await expect(page.getByTestId("notice")).toContainText("Approved by Hanne. Waiting for a manager's second approval.")
  await expect(state).toContainText("Waiting for second approval")
  await expect(page.getByTestId("four-eyes")).toContainText(
    "Approved by Hanne, waiting for a manager's second approval."
  )
  await expect(page.getByTestId("four-eyes")).toContainText("above €1,500")
  // Both approvers must see the same data: no corrections now.
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Re-run validation" })).toHaveCount(0)

  // Hanne (claims handler) can't give the second approval: no buttons, and why.
  await expect(approve).toHaveCount(0)
  await expect(page.locator(".action-hint")).toContainText("The second approval step needs a warranty manager.")
  // The server refuses it too.
  const id = page.url().split("/").at(-1) ?? ""
  const refused = await page.request.post(`/v1/claims/${id}/decision`, {
    data: { actor: "hanne", action: "approve", reason: null }
  })
  expect(refused.status()).toBe(409)
  await page.screenshot({ path: `${shots}/four-eyes-refused.png` })

  // Mathieu (manager) approves second: closed as approved.
  await page.getByLabel("Acting as").selectOption("mathieu")
  await expect(page.locator(".action-hint")).toContainText("Mathieu (manager). Your approval closes the claim.")
  await approve.click()
  await expect(page.getByTestId("notice")).toContainText("Claim approved by Mathieu.")
  await expect(state).toHaveText("Approved")
  await expect(page.locator(".actions")).toHaveCount(0)

  // The choice of user survives a reload.
  await page.reload()
  await expect(page.getByLabel("Acting as")).toHaveValue("mathieu")
  expect(errors).toEqual([])
})

test("request info needs a message; the claim then waits for the claimant, with a live countdown", async ({ page }) => {
  const errors = collectErrors(page)
  // doc-016: a handwritten claim with a failure date before installation: a review.
  await uploadAndOpen(page, "doc-016.pdf")
  await expect(page.getByTestId("state")).toContainText("Waiting for review")

  // Escape closes the reject dialog without deciding.
  await page.getByRole("button", { name: "Reject" }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()

  await page.getByRole("button", { name: "Request info" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("button", { name: "Send request" })).toBeDisabled()
  await dialog.getByTestId("reason").fill("Please send a photo of the type plate.")
  await dialog.getByRole("button", { name: "Send request" }).click()
  await expect(page.getByTestId("notice")).toContainText("Information requested from the claimant by Hanne.")
  await expect(page.getByTestId("state")).toContainText("Waiting for info")
  // Fields stay correctable while waiting for the claimant.
  await expect(page.getByRole("button", { name: "Edit Serial number" })).toHaveCount(1)

  // The timeline: AI calls with their model, the total cost, the next scheduled step.
  const timeline = page.locator(".timeline-card")
  await expect(timeline.locator(".event-ai_call .ai").first()).toBeVisible()
  await expect(timeline).toContainText(/AI cost \$\d+\.\d{4}/)
  await expect(timeline.locator(".event-upcoming")).toBeVisible()
  const countdown = page.locator(".claim-head .countdown-value")
  const first = await countdown.textContent()
  await expect.poll(() => countdown.textContent(), { timeout: 5000 }).not.toBe(first)

  await page.getByRole("link", { name: "All claims" }).click()
  await expect(page.locator("tr", { hasText: "doc-016.pdf" })).toContainText("Waiting for info")
  expect(errors).toEqual([])
})

test("correct a field inline, re-run validation; a lost connection keeps the claim on screen", async ({ page }) => {
  const errors = collectErrors(page)
  // doc-024: a part amount over its cap: a review.
  await uploadAndOpen(page, "doc-024.pdf")
  await expect(page.getByTestId("state")).toContainText("Waiting for review")

  // Escape cancels and gives focus back to the pencil.
  await page.getByRole("button", { name: "Edit Serial number" }).click()
  const serial = page.getByRole("textbox", { name: "Serial number" })
  await expect(serial).toBeFocused()
  await serial.press("Escape")
  await expect(serial).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Edit Serial number" })).toBeFocused()

  // Text corrections must survive the round trip through the audit history.
  await page.getByRole("button", { name: "Edit Invoice number" }).click()
  const invoice = page.getByRole("textbox", { name: "Invoice number" })
  await invoice.fill("INV-0042")
  await invoice.press("Enter")
  await expect(page.getByTestId("notice")).toContainText("Invoice number corrected")
  await page.reload()
  await expect(page.locator('.field[data-path="invoiceNumber"]')).toContainText("INV-0042")
  await expect(page.locator(".timeline .event-correction")).toContainText("INV-0042")

  // The language is a picker.
  await page.getByRole("button", { name: "Edit Language" }).click()
  await expect(page.getByRole("combobox", { name: "Language" })).toBeFocused()
  await page.getByRole("combobox", { name: "Language" }).press("Escape")

  await page.getByRole("button", { name: "Edit Total claimed" }).click()
  const total = page.getByRole("textbox", { name: "Total claimed" })
  await total.fill("1180,50")
  await total.press("Enter")
  await expect(page.getByTestId("notice")).toContainText("Total claimed corrected. Rules and decision re-evaluated.")
  await expect(page.locator('.field[data-path="totalAmount"] .field-value')).toHaveText("€1,180.50")
  await expect(page.locator('.field[data-path="totalAmount"]')).toContainText("corrected")
  await expect(page.locator(".claim-meta")).toContainText("€1,180.50")

  await page.getByRole("button", { name: "Re-run validation" }).click()
  await expect(page.getByTestId("notice")).toContainText("Validation re-run")

  // A failed re-fetch keeps the last claim on screen, with a banner, until the API answers again.
  const id = page.url().split("/").at(-1) ?? ""
  await page.route(`**/v1/claims/${id}`, (route) => route.abort())
  await expect(page.getByTestId("connection-lost")).toBeVisible({ timeout: 20_000 })
  await expect(page.locator(".field-row").first()).toBeVisible()
  await page.unroute(`**/v1/claims/${id}`)
  await expect(page.getByTestId("connection-lost")).toHaveCount(0, { timeout: 20_000 })
  expect(errors.filter((e) => !/ERR_FAILED|Failed to fetch|net::/.test(e))).toEqual([])
})

test("several uploads at once, a duplicate, and files refused before uploading", async ({ page }) => {
  await page.goto("/upload")
  const file = documentFile("doc-002.pdf")
  await chooseFiles(page, [file, documentFile("doc-009.pdf")])
  const cards = page.getByTestId("upload")
  await expect(cards).toHaveCount(2)
  await waitUntilDone(cards.filter({ hasText: "doc-002.pdf" }))
  await waitUntilDone(cards.filter({ hasText: "doc-009.pdf" }))

  // The same bytes again: the server says duplicate and links to the first claim.
  await chooseFiles(page, [file])
  await expect(cards).toHaveCount(3)
  await expect(cards.first().getByTestId("duplicate")).toContainText("Already received")
  await expect(cards.first().getByTestId("open-claim")).toHaveText(/Open existing claim/)

  // Wrong type and too large: refused before uploading, one message per reason.
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Choose files" }).click()
  await (await chooser).setFiles([
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
    { name: "huge.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(11 * 1024 * 1024) }
  ])
  const alert = page.getByRole("alert")
  await expect(alert).toContainText("notes.txt: only PDF, JPG and PNG")
  await expect(alert).toContainText("huge.pdf: larger than 10 MB")

  // The list shows both claims; the state filter lives in the URL.
  await page.goto("/")
  await expect(page.locator("tr", { hasText: "doc-002.pdf" })).toBeVisible()
  await page.getByLabel("Filter by state").selectOption("closed")
  await expect(page).toHaveURL(/\?state=closed$/)
  await expect(page.locator('table.claims tbody tr:not([data-state="closed"])')).toHaveCount(0)
  await page.locator("tr", { hasText: "doc-002.pdf" }).getByRole("link").click()
  await expect(page).toHaveURL(/\/claims\/[^/]+$/)
})
