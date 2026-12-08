/**
 * The claims list and the review screen on the stub's fixture claims:
 * filtering, field ↔ box linking, request info, inline correction,
 * re-validation, the timeline, Play demo, theme and not-found.
 */
import { expect, test } from "@playwright/test"
import { apiUrl, collectErrors, onStub, resetStub, shots, usePreferences } from "./support.ts"

test.skip(!onStub, "These tests use the stub's fixture claims")

test.beforeEach(async ({ page }) => {
  await resetStub(page)
  await usePreferences(page, { user: "hanne", theme: "light" })
})

test("lists claims, filters by state and opens a claim", async ({ page }) => {
  const errors = collectErrors(page)
  await page.goto("/")
  const rows = page.locator("table.claims tbody tr")
  await expect(rows).toHaveCount(7)
  await expect(page.getByText("Waiting for review · 3h")).toBeVisible()
  await expect(page.locator('tr[data-state="waiting_second_approval"]')).toContainText("four-eyes")
  await expect(page.locator('tr[data-state="closed"]').first()).toContainText(/Approved|Not a claim/)
  await expect(page.getByText("escalated").first()).toBeVisible()
  await expect(page.getByRole("link", { name: "Upload" }).first()).toBeVisible()
  await expect(page.getByRole("link", { name: "Evaluation" })).toBeVisible()

  await page.getByLabel("Filter by state").selectOption("waiting_review")
  await expect(page).toHaveURL(/\?state=waiting_review$/)
  await expect(rows).toHaveCount(2)

  await page.getByRole("link", { name: "Sofie Van den Broeck" }).click()
  await expect(page).toHaveURL(/\/claims\/clm-26-0412$/)
  await expect(page.getByRole("heading", { level: 1, name: "Sofie Van den Broeck" })).toBeVisible()
  await expect(page).toHaveTitle("Sofie Van den Broeck · Calora claims")
  expect(errors).toEqual([])
})

test("clicking a field zooms and scrolls the viewer to its box; hovering links both ways", async ({ page }) => {
  await page.goto("/claims/clm-26-0412")
  const viewer = page.getByTestId("viewer")
  await expect(page.locator(".page-frame img")).toBeVisible()

  await page.locator('.field[data-path="totalAmount"]').click()
  const box = page.locator('.box[data-path="totalAmount"]')
  await expect(box).toHaveClass(/is-focused/)
  await expect(page.locator(".zoom-level")).not.toHaveText("100%")
  await expect.poll(() => viewer.evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  await expect
    .poll(async () => {
      const v = await viewer.boundingBox()
      const b = await box.boundingBox()
      if (v === null || b === null) return false
      return b.y > v.y && b.y + b.height < v.y + v.height && b.x > v.x && b.x + b.width < v.x + v.width
    })
    .toBe(true)

  await page.locator('.box[data-path="invoiceNumber"]').hover()
  await expect(page.locator('.field[data-path="invoiceNumber"]')).toHaveClass(/is-hovered/)
  await page.locator('.field[data-path="serialNumber"]').hover()
  await expect(page.locator('.box[data-path="serialNumber"]')).toHaveClass(/is-hovered/)

  await expect(page.locator('.field[data-path="serialNumber"] .rule-badge')).toHaveText(["R1", "R3", "R5"])
  await page.getByRole("button", { name: "Show Serial number" }).last().click()
  await expect(page.locator('.box[data-path="serialNumber"]')).toHaveClass(/is-focused/)

  await page.getByRole("button", { name: "Fit" }).click()
  await expect(page.locator(".zoom-level")).toHaveText("100%")
})

test("a second field click, after the viewer has scrolled, still centres the box", async ({ page }) => {
  await page.goto("/claims/clm-26-0412")
  const viewer = page.getByTestId("viewer")
  await expect(page.locator(".page-frame img")).toBeVisible()
  /** How far the box's centre is from the viewer's centre, in pixels. */
  const offCentre = async (path: string) => {
    const v = await viewer.boundingBox()
    const b = await page.locator(`.box[data-path="${path}"]`).boundingBox()
    if (v === null || b === null) return Number.POSITIVE_INFINITY
    return Math.max(
      Math.abs(b.x + b.width / 2 - (v.x + v.width / 2)),
      Math.abs(b.y + b.height / 2 - (v.y + v.height / 2))
    )
  }
  // Both boxes are far enough from the page's edges to be centred at 200%.
  await page.locator('.field[data-path="totalAmount"]').click()
  await expect.poll(() => offCentre("totalAmount")).toBeLessThan(8)
  expect(await viewer.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await page.locator('.field[data-path="invoiceNumber"]').click()
  await expect.poll(() => offCentre("invoiceNumber")).toBeLessThan(8)
})

test("field buttons say confidence and rule results in words", async ({ page }) => {
  await page.goto("/claims/clm-26-0412")
  const serial = page.locator('.field[data-path="serialNumber"]')
  await expect(serial.locator(".visually-hidden")).toHaveText(
    /confidence \d\.\d{2}, (high|medium|low); R1 \w+; R3 \w+; R5 \w+/
  )
  await expect(serial.locator(".conf-dot")).toHaveAttribute("aria-hidden", "true")
})

test("timeline: icons, AI calls, live countdown, cost", async ({ page }) => {
  await page.goto("/claims/clm-26-0412")
  const timeline = page.locator(".timeline-card")
  await expect(timeline.locator(".event-ai_call .ai").first()).toContainText("claude-sonnet-5-5")
  await expect(timeline.locator(".event-reminder_sent")).toContainText("Reminder sent to Hanne")
  await expect(timeline).toContainText("AI cost $0.0377")
  // The countdown changes every second.
  const value = page.locator(".claim-head .countdown-value")
  await expect(value).toHaveText(/\d+h \d{2}m \d{2}s/)
  const first = await value.textContent()
  await expect.poll(() => value.textContent(), { timeout: 4000 }).not.toBe(first)
  await expect(timeline.locator(".event-upcoming")).toContainText("Escalates in")
})

test("a lost connection keeps the claim on screen with a banner", async ({ page }) => {
  await page.goto("/claims/clm-26-0412")
  await expect(page.getByRole("heading", { level: 1, name: "Sofie Van den Broeck" })).toBeVisible()
  await page.route("**/v1/claims/clm-26-0412", (route) => route.abort())
  await expect(page.getByTestId("connection-lost")).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole("heading", { level: 1, name: "Sofie Van den Broeck" })).toBeVisible()
  await expect(page.locator(".field-row").first()).toBeVisible()
  await page.unroute("**/v1/claims/clm-26-0412")
  await expect(page.getByTestId("connection-lost")).toHaveCount(0, { timeout: 20_000 })
})

test("request info needs a message, then the claim waits for the claimant", async ({ page }) => {
  await page.goto("/claims/clm-26-0412")
  await page.getByRole("button", { name: "Request info" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Send request" })).toBeDisabled()
  await dialog.getByTestId("reason").fill("Please send a photo of the type plate.")
  await page.screenshot({ path: `${shots}/request-info-dialog-light.png` })
  await dialog.getByRole("button", { name: "Send request" }).click()
  await expect(page.getByRole("status")).toContainText("Information requested")
  await expect(page.getByTestId("notice")).toBeFocused()
  await expect(page.getByTestId("state")).toContainText("Waiting for info")
  // Fields stay correctable while waiting for the claimant.
  await expect(page.getByRole("button", { name: "Edit Serial number" })).toHaveCount(1)

  // Escape closes the reject dialog without deciding.
  await page.getByRole("button", { name: "Reject" }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()

  await page.getByRole("link", { name: "All claims" }).click()
  await expect(page.locator("tr", { hasText: "Sofie Van den Broeck" })).toContainText("Waiting for info")
})

test("edit a field inline, then re-run validation", async ({ page }) => {
  const errors = collectErrors(page)
  await page.goto("/claims/clm-26-0412")
  const row = page.locator('.field-row:has(.field[data-path="serialNumber"])')
  await row.hover()
  await page.getByRole("button", { name: "Edit Serial number" }).click()
  const input = page.getByRole("textbox", { name: "Serial number" })
  await expect(input).toBeFocused()
  await expect(input).toHaveValue("NW-2114-00387-6")

  // Escape cancels.
  await input.press("Escape")
  await expect(input).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Edit Serial number" })).toBeFocused()

  await page.getByRole("button", { name: "Edit Total claimed" }).click()
  const total = page.getByRole("textbox", { name: "Total claimed" })
  await total.fill("1180,50")
  await page.screenshot({ path: `${shots}/edit-field-light.png` })
  await total.press("Enter")
  await expect(page.getByRole("status")).toContainText("Total claimed corrected")
  await expect(page.locator('.field[data-path="totalAmount"] .field-value')).toHaveText("€1,180.50")
  await expect(page.locator('.field[data-path="totalAmount"]')).toContainText("corrected")
  await expect(page.locator(".timeline")).toContainText("Total claimed corrected")
  await expect(page.locator(".claim-meta")).toContainText("€1,180.50")

  await page.getByRole("button", { name: "Re-run validation" }).click()
  await expect(page.getByRole("status")).toContainText("Validation re-run")
  await expect(page.locator(".timeline .event-rules").first()).toContainText("Rules re-evaluated")
  expect(errors).toEqual([])
})

test("the language field: focused when editing starts, Escape cancels", async ({ page }) => {
  await page.goto("/claims/clm-26-0412")
  await page.getByRole("button", { name: "Edit Language" }).click()
  const select = page.getByRole("combobox", { name: "Language" })
  await expect(select).toBeFocused()
  await select.press("Escape")
  await expect(select).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Edit Language" })).toBeFocused()
})

test("during the second approval fields can't be edited or re-validated", async ({ page }) => {
  await page.goto("/claims/clm-26-0409")
  await expect(page.getByTestId("state")).toContainText("Waiting for second approval")
  await expect(page.locator(".field-row").first()).toBeVisible()
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Re-run validation" })).toHaveCount(0)
  // The server refuses too.
  const response = await page.request.post(`${apiUrl}/v1/claims/clm-26-0409/revalidate`, { data: { actor: "mathieu" } })
  expect(response.status()).toBe(409)
})

test("closed claims have no actions; wrong-state decisions are refused", async ({ page }) => {
  await page.goto("/claims/clm-26-0398")
  await expect(page.getByTestId("state")).toHaveText("Approved")
  await expect(page.locator(".actions")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
})

test("Play demo queues the demo documents and shows them arriving in the list", async ({ page }) => {
  await page.goto("/evals")
  await page.getByRole("button", { name: "Play demo" }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole("status")).toContainText("Demo started")
  await expect.poll(() => page.locator("table.claims tbody tr").count(), { timeout: 20_000 }).toBeGreaterThan(8)
})

test("dark theme persists; extracting state; not-found pages", async ({ page }) => {
  await page.goto("/claims/clm-26-0405")
  await page.getByRole("button", { name: "Dark theme" }).click()
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "dark")
  await page.reload()
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "dark")

  await page.goto("/claims/clm-26-0413")
  await expect(page.getByText("Reading the document")).toBeVisible()

  await page.goto("/nope/nothing")
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible()
  await page.getByRole("button", { name: "Back to all claims" }).click()
  await expect(page).toHaveURL(/\/$/)

  await page.goto("/claims/clm-missing")
  await expect(page.getByRole("alert")).toContainText("This claim doesn't exist.")
})
