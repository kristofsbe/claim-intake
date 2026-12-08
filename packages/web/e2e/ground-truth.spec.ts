/**
 * Prediction vs ground truth, read-only: the dataset list and its filters, a
 * document's labelled truth boxes (approximate ones dashed) over the original
 * page, field ↔ box linking, j / k, and the comparison with the eval runs.
 */
import type { GroundTruthDetail, GroundTruthList } from "@claim-intake/domain"
import { expect, type Page, test } from "@playwright/test"
import { compareField } from "../src/components/compare.ts"
import { collectErrors, shots, usePreferences } from "./support.ts"

const listOf = async (page: Page): Promise<GroundTruthList> => (await page.request.get("/v1/ground-truth")).json()
const detailOf = async (page: Page, id: string): Promise<GroundTruthDetail> =>
  (await page.request.get(`/v1/ground-truth/${id}`)).json()

/** A degraded document with approximate boxes (doc-004 is a phone photo). */
const DEGRADED = "doc-004"

test.beforeEach(async ({ page }) => {
  await usePreferences(page, { user: "hanne", theme: "light" })
})

test("lists every document; filters live in the URL", async ({ page }) => {
  const errors = collectErrors(page)
  const list = await listOf(page)
  expect(list.sources.length, "the key-free OCR report is in the repo").toBeGreaterThan(0)
  await page.goto("/")
  await page.getByRole("link", { name: "Ground truth" }).click()
  await expect(page.getByRole("link", { name: "Ground truth" })).toHaveAttribute("aria-current", "page")
  const rows = page.locator("table.gt-table tbody tr")
  await expect(rows).toHaveCount(list.documents.length)
  await expect(page.getByTestId("sources")).toContainText("OCR")
  await expect(page.locator('tr[data-id="doc-035"]')).toContainText("Not a claim (triage)")

  await page.getByLabel("Filter by degradation").selectOption("yes")
  await expect(page).toHaveURL(/degraded=yes/)
  await expect(rows).toHaveCount(list.documents.filter((d) => d.degraded).length)
  await page.getByLabel("Filter by document type").selectOption("claim_form")
  await expect(rows).toHaveCount(list.documents.filter((d) => d.degraded && d.documentType === "claim_form").length)
  await expect(page).toHaveURL(/type=claim_form/)
  await page.reload()
  await expect(page.getByLabel("Filter by document type")).toHaveValue("claim_form")
  await expect(page.getByLabel("Filter by degradation")).toHaveValue("yes")
  expect(errors).toEqual([])
})

test("a document: labelled truth boxes, approximate ones dashed, fields and boxes linked, j / k", async ({ page }) => {
  const errors = collectErrors(page)
  const detail = await detailOf(page, DEGRADED)
  await page.goto(`/ground-truth/${DEGRADED}?compare=none`)
  await expect(page.locator(".page-frame img")).toBeVisible()
  await expect(page.getByRole("heading", { level: 1, name: DEGRADED })).toBeVisible()
  await expect(page).toHaveTitle(`${DEGRADED} · Ground truth · Calora claims`)

  // Read-only: plain values, no inputs or review buttons.
  await expect(page.locator(".claim-side input, .claim-side textarea")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Save|Confirm/ })).toHaveCount(0)
  await expect(page.getByTestId("value-brand")).toHaveText(String(detail.truth.values?.brand))

  const onPage1 = Object.entries(detail.truth.boxes).filter(([, b]) => b.page === 1)
  await expect(page.locator(".box-truth")).toHaveCount(onPage1.length)
  await expect(page.locator('.box-truth[data-path="brand"] .box-label')).toHaveText("Brand")
  const [approxPath] = onPage1.find(([, b]) => b.approximate) ?? []
  expect(approxPath, "the degraded document has an approximate box").toBeDefined()
  const approx = page.locator(`.box-truth[data-path="${approxPath}"]`)
  await expect(approx).toHaveClass(/is-approximate/)
  expect(await approx.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("dashed")

  // Click a field: its box is focused and the viewer zooms in on it.
  await page.locator('.gt-field[data-path="serialNumber"] .gt-field-name').click()
  await expect(page.locator('.box-truth[data-path="serialNumber"]')).toHaveClass(/is-focused/)
  await expect(page.locator(".zoom-level")).not.toHaveText("100%")
  // Click a box: its field is focused.
  await page.getByRole("button", { name: "Fit" }).click()
  await page.locator('.box-truth[data-path="brand"]').click()
  await expect(page.locator('.gt-field[data-path="brand"]')).toHaveClass(/is-focused/)

  // j / k: next and previous document, keeping the comparison choice.
  await page.locator("h1").click()
  await page.keyboard.press("j")
  await expect(page).toHaveURL(new RegExp(`/ground-truth/${detail.next}\\?compare=none$`))
  await expect(page.getByRole("heading", { level: 1, name: detail.next ?? "" })).toBeVisible()
  await page.keyboard.press("k")
  await expect(page).toHaveURL(new RegExp(`/ground-truth/${DEGRADED}\\?compare=none$`))
  expect(errors).toEqual([])
})

test("comparison: the OCR report's boxes are drawn and a box miss is marked", async ({ page }) => {
  const errors = collectErrors(page)
  const detail = await detailOf(page, DEGRADED)
  const values = detail.truth.values
  const paths = Object.keys(detail.truth.boxes)
  const ocr = detail.comparisons.find((c) => c.kind === "ocr_boxes")
  expect(ocr, "the OCR report scored this document").toBeDefined()

  // The OCR report is the default comparison.
  await page.goto(`/ground-truth/${DEGRADED}`)
  await expect(page.locator(".page-frame img")).toBeVisible()
  await expect(page.getByTestId("compare-select")).toHaveValue(ocr!.source)
  await expect(page.locator(".box-compare").first()).toBeAttached()
  await expect(page.getByTestId("mismatch-summary")).toContainText(/\d+ box miss/)
  const miss = paths.find((p) => compareField(p, values, detail.truth.boxes, ocr!).box._tag === "miss")
  if (miss !== undefined) {
    const row = page.locator(`.gt-field[data-path="${miss}"]`)
    await expect(row).toHaveClass(/has-box-miss/)
    await expect(row.getByTestId("box-status")).toContainText(/box (miss|missing|on another page)/)
    await expect(page.locator(`.box-truth[data-path="${miss}"]`)).toHaveClass(/is-miss/)
  } else {
    await expect(page.getByTestId("mismatch-summary")).toContainText("0 box misses")
  }
  // The OCR report locates the true values: it has no values to disagree with.
  await expect(page.locator(".gt-field.has-value-mismatch")).toHaveCount(0)
  await page.screenshot({ path: `${shots}/ground-truth-ocr.png` })

  // A non-claim: no values, expected to go to triage.
  await page.goto("/ground-truth/doc-035")
  await expect(page.getByTestId("expected-decision")).toHaveText("Triage (not a claim)")
  await expect(page.getByText("no values or rules; a person triages it")).toBeVisible()
  expect(errors).toEqual([])
})
