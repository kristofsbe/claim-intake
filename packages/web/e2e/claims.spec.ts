import { mkdirSync } from "node:fs"
import { expect, test } from "@playwright/test"

const shots = "/tmp/claim-intake-ui-spike"
mkdirSync(shots, { recursive: true })

test.beforeEach(async ({ request }) => {
  await request.post("http://localhost:8280/__reset")
})

test("lists claims, filters by state and opens a claim", async ({ page }) => {
  const errors: Array<string> = []
  page.on("pageerror", (e) => errors.push(e.message))

  await page.goto("/")
  const rows = page.locator("table.claims tbody tr")
  await expect(rows).toHaveCount(7)
  await expect(page.getByText("Waiting for review · 3h")).toBeVisible()
  await expect(page.getByText("escalated").first()).toBeVisible()
  await page.screenshot({ path: `${shots}/01-list.png` })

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
  await page.screenshot({ path: `${shots}/02-detail.png` })

  // Click the total amount field: its box is focused, the viewer zooms in and
  // scrolls the box into the middle of the viewport.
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
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${shots}/03-field-focused.png` })

  // Hovering a box highlights its field row…
  await page.locator('.box[data-path="invoiceNumber"]').hover()
  await expect(page.locator('.field[data-path="invoiceNumber"]')).toHaveClass(/is-hovered/)
  // …and hovering a field row highlights its box.
  await page.locator('.field[data-path="serialNumber"]').hover()
  await expect(page.locator('.box[data-path="serialNumber"]')).toHaveClass(/is-hovered/)

  // Rule badges and the decision link fields too.
  await expect(page.locator('.field[data-path="serialNumber"] .rule-badge')).toHaveText(["R1", "R3", "R5"])
  await page.getByRole("button", { name: "Show Serial number" }).last().click()
  await expect(page.locator('.box[data-path="serialNumber"]')).toHaveClass(/is-focused/)

  // Zoom controls.
  await page.getByRole("button", { name: "Fit" }).click()
  await expect(page.locator(".zoom-level")).toHaveText("100%")
})

test("decisions go through the decide Command and respect four-eyes", async ({ page }) => {
  // Hanne gave the first approval: she can't give the second.
  await page.goto("/claims/clm-26-0409")
  const approve = page.getByRole("button", { name: "Approve", exact: true })
  await expect(approve).toBeDisabled()
  await expect(page.getByText("Waiting for a manager's second approval.")).toBeVisible()

  // Mathieu (manager) can.
  await page.getByLabel("Acting as").selectOption("mathieu")
  await expect(approve).toBeEnabled()
  await approve.click()
  await expect(page.getByRole("status")).toContainText("Claim closed as approved")
  await expect(page.locator(".state-pill")).toHaveText("Closed · approved")
  await expect(page.getByText("Approved by Mathieu")).toBeVisible()

  // Request info opens a dialog that needs a reason.
  await page.goto("/claims/clm-26-0412")
  await page.getByRole("button", { name: "Request info" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Send request" })).toBeDisabled()
  await dialog.locator("textarea").fill("Please send a photo of the type plate.")
  await page.screenshot({ path: `${shots}/04-request-info-dialog.png` })
  await dialog.getByRole("button", { name: "Send request" }).click()
  await expect(page.getByRole("status")).toContainText("Information requested")
  await expect(page.locator(".state-pill")).toContainText("Waiting for info")

  // The list picks the change up.
  await page.getByRole("link", { name: "← All claims" }).click()
  await expect(page.locator("tr", { hasText: "Sofie Van den Broeck" })).toContainText("Waiting for info")
})

test("dark theme and not-found page", async ({ page }) => {
  await page.goto("/claims/clm-26-0405")
  await page.getByRole("button", { name: "Dark theme" }).click()
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "dark")
  await page.locator('.field[data-path="installDate"]').click()
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/05-detail-dark.png` })

  await page.getByRole("link", { name: "← All claims" }).click()
  await expect(page.locator("table.claims tbody tr")).toHaveCount(7)
  await page.screenshot({ path: `${shots}/06-list-dark.png` })

  await page.goto("/claims/clm-26-0413")
  await expect(page.getByText("Reading the document")).toBeVisible()
  await page.screenshot({ path: `${shots}/07-extracting.png` })

  await page.goto("/nope/nothing")
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible()
  await page.getByRole("button", { name: "Back to all claims" }).click()
  await expect(page).toHaveURL("http://localhost:3200/")

  await page.goto("/claims/clm-missing")
  await expect(page.getByRole("alert")).toContainText("This claim doesn't exist.")
})
