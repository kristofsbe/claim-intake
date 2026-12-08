/**
 * The ground-truth review screen: the dataset list with progress and filters,
 * a document's truth boxes over the original page, field ↔ box linking, j / k
 * / c, editing and confirming, read-only mode, and the error-analysis view.
 *
 * On the stub (default) everything runs; edits stay in the stub's memory. On
 * the real server (E2E_API_URL / E2E_BASE_URL) the read-only checks always
 * run, and confirm / save only when the server has LABEL_EDITING=true. Save
 * then puts the original value back with a second save, so the truth file
 * ends unchanged (its review history keeps both entries).
 */
import type { GroundTruthDetail, GroundTruthList } from "@claim-intake/domain"
import { expect, type Page, test } from "@playwright/test"
import { compareField } from "../src/components/compare.ts"
import { apiUrl, collectErrors, onStub, resetStub, usePreferences } from "./support.ts"

const shotsDir = "/tmp/claim-intake-gt"

const listOf = async (page: Page): Promise<GroundTruthList> =>
  (await page.request.get(`${apiUrl}/v1/ground-truth`)).json()
const detailOf = async (page: Page, id: string): Promise<GroundTruthDetail> =>
  (await page.request.get(`${apiUrl}/v1/ground-truth/${id}`)).json()

/** A degraded document with approximate boxes (doc-004 is a phone photo). */
const DEGRADED = "doc-004"

test.beforeEach(async ({ page }) => {
  await resetStub(page)
  await usePreferences(page, { user: "hanne", theme: "light" })
})

test("lists every document with the review progress, and filters in the URL", async ({ page }) => {
  const errors = collectErrors(page)
  const list = await listOf(page)
  if (onStub) expect(list.total).toBe(40)
  await page.goto("/ground-truth")
  await expect(page.getByRole("link", { name: "Ground truth" })).toHaveAttribute("aria-current", "page")
  const rows = page.locator("table.gt-table tbody tr")
  await expect(rows).toHaveCount(list.total)
  await expect(page.getByTestId("progress")).toHaveText(`${list.reviewed} / ${list.total} reviewed`)
  await expect(rows.locator('[data-testid="unreviewed-mark"]')).toHaveCount(list.total - list.reviewed)

  await page.getByTestId("unreviewed-only").check()
  await expect(page).toHaveURL(/\?status=unreviewed$/)
  await expect(rows).toHaveCount(list.total - list.reviewed)
  await page.getByTestId("unreviewed-only").uncheck()
  await expect(rows).toHaveCount(list.total)

  await page.getByLabel("Filter by degradation").selectOption("yes")
  await expect(page).toHaveURL(/degraded=yes/)
  await expect(rows).toHaveCount(list.documents.filter((d) => d.degraded).length)
  await page.getByLabel("Filter by document type").selectOption("invoice")
  await expect(rows).toHaveCount(list.documents.filter((d) => d.degraded && d.documentType === "invoice").length)

  // A reload keeps the filters.
  await expect(page).toHaveURL(/type=invoice/)
  await page.reload()
  await expect(page.getByLabel("Filter by document type")).toHaveValue("invoice")
  await expect(page.getByLabel("Filter by degradation")).toHaveValue("yes")

  if (onStub) {
    // A review shows in the progress and drops the document from "unreviewed only".
    await page.request.post(`${apiUrl}/v1/ground-truth/doc-001/confirm`)
    await page.goto("/ground-truth?status=unreviewed")
    await expect(page.getByTestId("progress")).toHaveText("1 / 40 reviewed")
    await expect(rows).toHaveCount(39)
    await expect(page.locator('tr[data-id="doc-001"]')).toHaveCount(0)
  }
  expect(errors).toEqual([])
})

test("a document shows its truth boxes, labelled, approximate ones dashed; fields and boxes link both ways", async ({
  page
}) => {
  const errors = collectErrors(page)
  const detail = await detailOf(page, DEGRADED)
  await page.goto(`/ground-truth/${DEGRADED}?compare=none`)
  await expect(page.locator(".page-frame img")).toBeVisible()
  await expect(page.getByRole("heading", { level: 1, name: DEGRADED })).toBeVisible()
  await expect(page).toHaveTitle(`${DEGRADED} · Ground truth · Calora claims`)

  const onPage1 = Object.entries(detail.truth.boxes).filter(([, b]) => b.page === 1)
  await expect(page.locator(".box-truth")).toHaveCount(onPage1.length)
  await expect(page.locator('.box-truth[data-path="brand"] .box-label')).toHaveText("Brand")
  const [approxPath] = onPage1.find(([, b]) => b.approximate) ?? []
  expect(approxPath, "the degraded document has an approximate box").toBeDefined()
  const approx = page.locator(`.box-truth[data-path="${approxPath}"]`)
  await expect(approx).toHaveClass(/is-approximate/)
  expect(await approx.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("dashed")

  // Click a field: its box is focused, the viewer zooms in and scrolls to it.
  await page.locator('.gt-field[data-path="serialNumber"] .gt-field-name').click()
  const box = page.locator('.box-truth[data-path="serialNumber"]')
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

  // Hovering a box highlights its field.
  await page.getByRole("button", { name: "Fit" }).click()
  await page.locator('.box-truth[data-path="brand"]').hover()
  await expect(page.locator('.gt-field[data-path="brand"]')).toHaveClass(/is-hovered/)

  // j / k: next and previous document.
  await page.locator("h1").click()
  await page.keyboard.press("j")
  await expect(page).toHaveURL(new RegExp(`/ground-truth/${detail.next}\\?compare=none$`))
  await expect(page.getByRole("heading", { level: 1, name: detail.next ?? "" })).toBeVisible()
  await page.keyboard.press("k")
  await expect(page).toHaveURL(new RegExp(`/ground-truth/${DEGRADED}\\?compare=none$`))
  expect(errors).toEqual([])
})

test("editing a value and saving marks the document reviewed with a history entry; c confirms", async ({ page }) => {
  await resetStub(page, "empty", { labelEditing: true })
  const list = await listOf(page)
  test.skip(!list.labelEditing, "The server runs without LABEL_EDITING=true")
  const errors = collectErrors(page)
  const id = "doc-002"
  const before = await detailOf(page, id)
  const original = before.truth.values?.invoiceNumber ?? ""
  const edited = `${original}-E2E`

  await page.goto(`/ground-truth/${id}`)
  const save = page.getByRole("button", { name: /^Save changes/ })
  await expect(save).toBeDisabled()
  const input = page.getByTestId("input-invoiceNumber")
  await input.fill(edited)
  await expect(page.locator('.gt-field[data-path="invoiceNumber"]')).toHaveClass(/is-edited/)
  // While a change is unsaved, Confirm is off and j doesn't leave the page.
  await expect(page.getByRole("button", { name: "Confirm" })).toBeDisabled()
  await expect(save).toHaveText("Save changes (1)")
  await save.click()
  await expect(page.getByTestId("review-state")).toHaveText("Reviewed")
  await expect(page.getByTestId("notice")).toContainText("Saved 1 change")
  await expect(page.getByTestId("history").locator(".gt-history-entry").first()).toContainText(
    `Invoice number: ${original || "empty"} → ${edited}`
  )
  await expect(input).toHaveValue(edited)
  await expect(save).toBeDisabled()

  if (!onStub) {
    // Put the original back, so the truth file ends unchanged.
    await input.fill(original)
    await save.click()
    await expect(page.getByTestId("history").locator(".gt-history-entry").first()).toContainText(
      `Invoice number: ${edited} → ${original || "empty"}`
    )
  }

  // c confirms (not while typing in a field).
  const next = before.next ?? "doc-003"
  await page.goto(`/ground-truth/${next}`)
  await expect(page.locator(".page-frame img")).toBeVisible()
  const entries = await page.getByTestId("history").locator(".gt-history-entry").count()
  const brand = page.getByTestId("input-brand")
  await brand.press("End")
  await brand.press("c")
  await expect(brand).toHaveValue(/c$/)
  await page.waitForTimeout(300)
  await expect(page.getByTestId("history").locator(".gt-history-entry")).toHaveCount(entries)
  await brand.press("Backspace")
  await expect(page.getByRole("button", { name: "Confirm" })).toBeEnabled()
  await page.locator("h1").click()
  await page.keyboard.press("c")
  await expect(page.getByTestId("review-state")).toHaveText("Reviewed")
  await expect(page.getByTestId("history").locator(".gt-history-entry")).toHaveCount(entries + 1)
  await expect(page.getByTestId("history").locator(".gt-history-entry").first()).toContainText("confirmed")

  await page.goto("/ground-truth")
  await expect(page.locator(`tr[data-id="${id}"] [data-testid="reviewed-mark"]`)).toBeVisible()
  await expect(page.locator(`tr[data-id="${next}"] [data-testid="reviewed-mark"]`)).toBeVisible()
  expect(errors).toEqual([])
})

test("read-only mode: a banner, no buttons, read-only inputs; still a viewer", async ({ page }) => {
  await resetStub(page, "empty", { labelEditing: false })
  const list = await listOf(page)
  test.skip(list.labelEditing, "The server runs with LABEL_EDITING=true")
  const errors = collectErrors(page)
  await page.goto("/ground-truth")
  await expect(page.getByTestId("read-only")).toContainText("Read-only. Start with pnpm label to edit.")

  await page.goto(`/ground-truth/${DEGRADED}`)
  await expect(page.locator(".page-frame img")).toBeVisible()
  await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Save changes/ })).toHaveCount(0)
  await expect(page.getByTestId("input-brand")).toHaveAttribute("readonly", "")
  await expect(page.getByTestId("rule-R1")).toBeDisabled()
  const state = await page.getByTestId("review-state").textContent()
  await page.locator("h1").click()
  await page.keyboard.press("c")
  await page.waitForTimeout(300)
  await expect(page.getByTestId("review-state")).toHaveText(state ?? "")
  // Viewing still works.
  await page.locator('.gt-field[data-path="brand"] .gt-field-name').click()
  await expect(page.locator('.box-truth[data-path="brand"]')).toHaveClass(/is-focused/)
  expect(errors).toEqual([])
})

test("comparison: a strategy's value mismatches and the OCR report's box misses are marked", async ({ page }) => {
  const errors = collectErrors(page)
  const detail = await detailOf(page, DEGRADED)
  const values = detail.truth.values
  const paths = values === null ? [] : Object.keys(detail.truth.boxes)

  // A strategy run (synthetic today) with a value that differs from the truth.
  const strategy = detail.comparisons
    .filter((c) => c.kind === "strategy" && c.values !== null)
    .map((c) => ({ c, field: paths.find((p) => compareField(p, values, detail.truth.boxes, c).valueMismatch) }))
    .find((x) => x.field !== undefined)
  test.skip(strategy === undefined, "No strategy run disagrees with this document's truth")
  const { c: run, field } = strategy!

  await page.goto(`/ground-truth/${DEGRADED}`)
  await expect(page.locator(".page-frame img")).toBeVisible()
  await page.getByTestId("compare-select").selectOption(run.source)
  await expect(page).toHaveURL(new RegExp(`compare=${run.source}`))
  if (run.synthetic) await expect(page.getByTestId("synthetic-run")).toContainText("Synthetic, not a result")
  const row = page.locator(`.gt-field[data-path="${field}"]`)
  await expect(row).toHaveClass(/has-value-mismatch/)
  await expect(row.getByTestId("compared-value")).toContainText("mismatch")
  await expect(page.locator(`.box-truth[data-path="${field}"]`)).toHaveClass(/is-mismatch/)
  await expect(page.getByTestId("mismatch-summary")).toContainText(/[1-9]\d* value mismatch/)
  await expect(page.locator(".box-compare").first()).toBeAttached()
  if (run.decision !== null) await expect(page.getByTestId("compared-decision")).toBeVisible()

  // The OCR report: boxes only; a box that misses (IoU < 0.5) is marked on the field and the page.
  const ocr = detail.comparisons.find((c) => c.kind === "ocr_boxes")
  const miss = ocr && paths.find((p) => compareField(p, values, detail.truth.boxes, ocr).box._tag === "miss")
  if (ocr !== undefined && miss !== undefined) {
    await page.getByTestId("compare-select").selectOption(ocr.source)
    await expect(page.getByTestId("synthetic-run")).toHaveCount(0)
    const missRow = page.locator(`.gt-field[data-path="${miss}"]`)
    await expect(missRow).toHaveClass(/has-box-miss/)
    await expect(missRow.getByTestId("box-status")).toContainText(/box (miss|missing)/)
    await expect(page.locator(`.box-truth[data-path="${miss}"]`)).toHaveClass(/is-miss/)
    await expect(page.locator(".gt-field.has-value-mismatch")).toHaveCount(0)
  }
  expect(errors).toEqual([])
})

for (const theme of ["light", "dark"] as const) {
  test(`screenshots, ${theme} theme`, async ({ page }) => {
    test.skip(!onStub, "Screenshots use the stub")
    await page.addInitScript((t) => {
      localStorage.setItem("claim-intake/preferences", JSON.stringify({ user: "hanne", theme: t }))
    }, theme)
    await page.request.post(`${apiUrl}/v1/ground-truth/doc-001/confirm`)
    await page.request.post(`${apiUrl}/v1/ground-truth/doc-003/confirm`)
    await page.goto("/ground-truth")
    await expect(page.locator("table.gt-table tbody tr")).toHaveCount(40)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${shotsDir}/list-${theme}.png` })

    await page.goto(`/ground-truth/${DEGRADED}?compare=synthetic-strategy-B`)
    await expect(page.locator(".page-frame img")).toBeVisible()
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${shotsDir}/detail-${theme}.png` })
    await page.screenshot({ path: `${shotsDir}/detail-full-${theme}.png`, fullPage: true })
    await page.locator('.gt-field[data-path="model"] .gt-field-name').click()
    await page.waitForTimeout(900)
    await page.screenshot({ path: `${shotsDir}/detail-zoom-${theme}.png` })

    await page.goto(`/ground-truth/doc-002?compare=ocr`)
    await expect(page.locator(".page-frame img")).toBeVisible()
    await page.getByTestId("input-invoiceNumber").fill("F2026/9999")
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${shotsDir}/detail-edit-${theme}.png` })

    await resetStub(page, "empty", { labelEditing: false })
    await page.goto("/ground-truth")
    await expect(page.getByTestId("read-only")).toBeVisible()
    await page.screenshot({ path: `${shotsDir}/list-read-only-${theme}.png` })
  })
}
