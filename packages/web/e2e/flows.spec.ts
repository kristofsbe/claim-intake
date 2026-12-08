/**
 * The main flows: upload → live progress → review → approve; four-eyes; the
 * evals page. Runs against the stub by default and against the real stack
 * with E2E_BASE_URL / E2E_API_URL (see playwright.config.ts).
 *
 * On the real stack, documents are uploaded as they are (fake LLM mode knows
 * them by SHA-256), so a re-run gets `duplicate: true` and continues on the
 * existing claim; a step that needs a fresh claim is skipped when the
 * existing one has moved on.
 */
import { expect, type Locator, type Page, test } from "@playwright/test"
import { chooseFiles, collectErrors, documentFile, onStub, resetStub, shots, usePreferences } from "./support.ts"

test.beforeEach(async ({ page }) => {
  await resetStub(page)
  await usePreferences(page, { user: "hanne", theme: "light" })
})

/** Waits until an upload card is through the workflow (or recognised as a duplicate). */
const waitUntilDone = async (card: Locator) => {
  await expect(card.getByTestId("open-claim")).toBeVisible({ timeout: 60_000 })
  return (await card.getByTestId("duplicate").count()) > 0
}

const openClaim = async (page: Page, card: Locator) => {
  await card.getByTestId("open-claim").click()
  await expect(page).toHaveURL(/\/claims\/[^/]+$/)
  await expect(page.getByTestId("state")).toBeVisible()
}

test("(a) upload → live progress → review screen with boxes → approve", async ({ page }) => {
  const errors = collectErrors(page)
  await page.goto("/upload")
  await expect(page.getByRole("heading", { level: 1, name: "Upload a claim" })).toBeVisible()
  await page.screenshot({ path: `${shots}/upload-empty-light.png` })

  // doc-006: a claim over €500 (review) without four-eyes.
  await chooseFiles(page, [documentFile("doc-006.pdf")])
  const card = page.getByTestId("upload").first()
  await expect(card).toContainText("doc-006.pdf")
  if (onStub) {
    // The stepper walks through the workflow states while the claim is polled.
    await expect(card.locator('.step[aria-current="step"]')).toBeVisible()
    await page.screenshot({ path: `${shots}/upload-progress-light.png` })
  }
  const duplicate = await waitUntilDone(card)
  if (!duplicate) {
    await expect(card.locator(".step-label").last()).toHaveText(/Waiting for review|Auto-approved|Approved/)
    await expect(card.locator(".step-done")).toHaveCount(6)
  }
  await page.screenshot({ path: `${shots}/upload-done-light.png` })

  // Review screen: the page with its evidence boxes.
  await openClaim(page, card)
  await expect(page.locator(".page-frame img")).toBeVisible()
  await expect.poll(() => page.locator(".page-frame .box").count()).toBeGreaterThan(5)
  await page.locator('.field[data-path="totalAmount"]').click()
  await expect(page.locator('.box[data-path="totalAmount"]')).toHaveClass(/is-focused/)

  const state = page.getByTestId("state")
  if ((await state.textContent())?.startsWith("Waiting for review")) {
    await page.getByRole("button", { name: "Approve", exact: true }).click()
    await expect(page.getByRole("status")).toContainText(/approved/i)
    await expect(state).toHaveText("Approved")
    await expect(page.locator(".timeline")).toContainText(/Approved by Hanne|Hanne approved/)
  } else {
    test.info().annotations.push({ type: "note", description: `claim was already ${await state.textContent()}` })
  }
  expect(errors).toEqual([])
})

test("several uploads in a row, a duplicate and a document that isn't a claim", async ({ page }) => {
  await page.goto("/upload")
  const file = documentFile("doc-001.pdf")
  await chooseFiles(page, [file, documentFile("doc-035.pdf")])
  const cards = page.getByTestId("upload")
  await expect(cards).toHaveCount(2)
  const invoice = cards.filter({ hasText: "doc-035.pdf" })
  if (!(await waitUntilDone(invoice))) {
    await expect(invoice.locator(".step-label").last()).toHaveText("Closed as not a claim")
    await expect(invoice.locator(".step-skipped")).toHaveCount(2)
  }
  await waitUntilDone(cards.filter({ hasText: "doc-001.pdf" }))

  // The same bytes again: the server says duplicate and links to the first claim.
  await chooseFiles(page, [file])
  await expect(cards).toHaveCount(3)
  const duplicate = cards.first()
  await expect(duplicate.getByTestId("duplicate")).toContainText("Already received")
  await expect(duplicate.getByTestId("open-claim")).toHaveText(/Open existing claim/)
  await page.screenshot({ path: `${shots}/upload-several-light.png`, fullPage: true })

  // Wrong type and too large: rejected before uploading, one message per reason.
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Choose files" }).click()
  await (await chooser).setFiles([
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
    { name: "huge.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(11 * 1024 * 1024) }
  ])
  const alert = page.getByRole("alert")
  await expect(alert).toContainText("notes.txt: only PDF, JPG and PNG")
  await expect(alert).toContainText("huge.pdf: larger than 10 MB")
})

test("a failed claim shows where the workflow stopped", async ({ page }) => {
  test.skip(!onStub, "The stub fails uploads named corrupt*")
  await page.goto("/upload")
  await chooseFiles(page, [{ ...documentFile("doc-006.pdf", true), name: "corrupt-scan.pdf" }])
  const card = page.getByTestId("upload").first()
  await expect(card.locator(".step-failed")).toHaveCount(1, { timeout: 20_000 })
  await expect(card.locator('.step[data-step="extracting"]')).toHaveClass(/step-failed/)
  await expect(card.locator('.step[data-step="extracting"] .step-label')).toHaveText("Extracting failed")
  await expect(card.locator(".step-done")).toHaveCount(3)
  await expect(card.locator('.step[data-step="validating"]')).toContainText("not reached")
  await expect(card.locator('.step[data-step="decision"]')).toContainText("not reached")
})

test("the upload page says so when a claim can't be loaded, instead of spinning", async ({ page }) => {
  test.skip(!onStub, "Needs a fresh claim")
  await page.route(/\/v1\/claims\/clm-[^/]+$/, (route) => route.abort())
  await page.goto("/upload")
  await chooseFiles(page, [documentFile("doc-006.pdf", true)])
  const card = page.getByTestId("upload").first()
  await expect(card.getByTestId("claim-error")).toContainText("couldn't be loaded")
  await page.unroute(/\/v1\/claims\/clm-[^/]+$/)
  await expect(card.locator(".stepper")).toBeVisible({ timeout: 20_000 })
})

test("(b) four-eyes: Hanne approves, can't approve again, Mathieu gives the second approval", async ({ page }) => {
  const errors = collectErrors(page)
  // doc-003: €2,180, all rules pass, so approving needs a manager's second approval.
  await page.goto("/upload")
  await chooseFiles(page, [documentFile("doc-003.pdf")])
  const card = page.getByTestId("upload").first()
  const duplicate = await waitUntilDone(card)
  if (!duplicate) await expect(card.locator(".step-label").last()).toHaveText("Waiting for review")
  await openClaim(page, card)

  const approve = page.getByRole("button", { name: "Approve", exact: true })
  const state = page.getByTestId("state")
  const current = (await state.textContent()) ?? ""
  test.skip(
    !current.startsWith("Waiting for review") && !current.startsWith("Waiting for second approval"),
    `The doc-003 claim is already "${current}": reset the database to run this flow again.`
  )

  if (current.startsWith("Waiting for review")) {
    await expect(page.getByText("Four-eyes applies")).toBeVisible()
    // First approval by Hanne (claims handler): the server answers "finalising",
    // then the workflow opens the second-approval wait.
    await approve.click()
    const notice = page.getByTestId("notice")
    await expect(notice).toContainText("Approved by Hanne. Waiting for a manager's second approval.")
    await expect(notice).toBeFocused()
    if (onStub) {
      await expect(state).toContainText("Finalising")
      await expect(page.locator(".actions")).toHaveCount(0)
    }
    await expect(state).toContainText("Waiting for second approval")
    // Both approvers must see the same data: no corrections now.
    await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Re-run validation" })).toHaveCount(0)
  }
  await expect(page.getByTestId("four-eyes")).toContainText(
    /Approved by \w+, waiting for a manager's second approval\./
  )

  // Hanne can't give the second approval: the server refuses, shown inline.
  await approve.click()
  const error = page.getByTestId("action-error")
  await expect(error).toBeVisible()
  if (onStub) await expect(error).toContainText("Four-eyes")
  await expect(state).toContainText("Waiting for second approval")
  await page.screenshot({ path: `${shots}/four-eyes-refused-light.png` })

  // Mathieu (manager) approves second: closed as approved.
  await page.getByLabel("Acting as").selectOption("mathieu")
  await expect(page.locator(".action-hint")).toContainText("Mathieu (manager)")
  await approve.click()
  await expect(page.getByTestId("notice")).toContainText("Claim approved by Mathieu.")
  await expect(state).toHaveText("Approved")
  await expect(page.locator(".timeline")).toContainText("Mathieu")
  await expect(page.getByTestId("action-error")).toHaveCount(0)
  await expect(page.locator(".actions")).toHaveCount(0)

  // The choice of user survives a reload.
  await page.reload()
  await expect(page.getByLabel("Acting as")).toHaveValue("mathieu")
  expect(errors).toEqual([])
})

test("(c) evals page: empty state, then the sample report", async ({ page }) => {
  test.skip(!onStub, "The real server serves whatever reports exist")
  await page.goto("/evals")
  await expect(page.getByTestId("evals-empty")).toContainText("No eval runs yet — run pnpm record then pnpm eval:all")
  await page.screenshot({ path: `${shots}/evals-empty-light.png` })

  await resetStub(page, "sample")
  await page.reload()
  await expect(page.getByTestId("synthetic-banner")).toContainText("Synthetic data, not results")
  await expect(page.locator(".kpi")).toHaveCount(4)
  await expect(page.getByTestId("wrong-auto-A")).toHaveText("0.0%")
  // The rate's denominator: documents that should not have been auto-approved.
  await expect(page.locator('.kpi[aria-label="Strategy B"] .kpi-caption')).toContainText(
    "2 of 24 that needed a human or closing"
  )
  // Synthetic reports never get the "safest" recommendation.
  await expect(page.locator(".kpi .chip-ok", { hasText: "safest" })).toHaveCount(0)
  await expect(page.locator("table.compare tbody tr")).toHaveCount(4)
  await expect(page.locator(".chip-synthetic").first()).toBeVisible()
  await expect(page.getByTestId("ocr-report")).toContainText("Degraded scans and photos")

  // Picking a strategy keeps it in the URL and switches the detail tables.
  await page.getByRole("button", { name: "Strategy B" }).click()
  await expect(page).toHaveURL(/\?strategy=B$/)
  await expect(page.getByRole("heading", { name: "Strategy B in detail" })).toBeVisible()
  await expect(page.locator(".confusion .cell-danger").first()).toBeVisible()
  // A claim closed as "not a claim" is its own kind: dropped, no human involved.
  await page.getByRole("button", { name: "Strategy D" }).click()
  await expect(page.locator(".confusion .cell-dropped")).toHaveText("1")
  await expect(page.locator(".confusion .cell-error")).toHaveText("1")
  await expect(page.locator(".confusion-legend")).toContainText("claim dropped, no human")
  await expect(page.getByTestId("field-scores").locator("tbody tr")).toHaveCount(15)
})

test("(c) evals page renders against any API", async ({ page }) => {
  await page.goto("/evals")
  await expect(page.getByRole("heading", { level: 1, name: "Evaluation" })).toBeVisible()
  await expect(page.getByTestId("evals-empty").or(page.locator("table.compare"))).toBeVisible()
  await page.screenshot({ path: `${shots}/evals-${onStub ? "stub" : "real"}-light.png`, fullPage: true })
})
