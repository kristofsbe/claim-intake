/**
 * Screenshots of every page in both themes, for review and the README:
 * /tmp/claim-intake-ui-full/<page>-<theme>.png. Stub only (fixture claims).
 */
import { expect, test } from "@playwright/test"
import { chooseFiles, collectErrors, documentFile, onStub, resetStub, shots, usePreferences } from "./support.ts"

test.skip(!onStub, "Screenshots use the stub's fixture claims")

for (const theme of ["light", "dark"] as const) {
  test(`every page, ${theme} theme`, async ({ page }) => {
    const errors = collectErrors(page)
    await resetStub(page, "sample")
    await usePreferences(page, { user: "hanne", theme })
    const shot = async (name: string, fullPage = false) => {
      await page.waitForTimeout(350)
      await page.screenshot({ path: `${shots}/${name}-${theme}.png`, fullPage })
    }

    await page.goto("/")
    await expect(page.locator("table.claims tbody tr")).toHaveCount(7)
    await shot("01-claims")

    await page.goto("/claims/clm-26-0412")
    await expect(page.locator(".page-frame img")).toBeVisible()
    await page.locator('.field[data-path="serialNumber"]').click()
    await page.waitForTimeout(500)
    await shot("02-review")
    await shot("02-review-full", true)

    await page.goto("/claims/clm-26-0409")
    await expect(page.getByTestId("four-eyes")).toBeVisible()
    await shot("03-four-eyes")

    await page.goto("/claims/clm-26-0405")
    await expect(page.locator(".page-frame img")).toBeVisible()
    await page.getByRole("button", { name: "Edit Installer VAT" }).click()
    await shot("04-edit-field")

    await page.goto("/claims/clm-26-0398")
    await expect(page.getByTestId("state")).toHaveText("Approved")
    await shot("05-closed-approved")

    await page.goto("/claims/clm-26-0396")
    await shot("06-not-a-claim")

    await page.goto("/upload")
    await shot("07-upload-empty")
    await chooseFiles(page, [
      documentFile("doc-003.pdf"),
      documentFile("doc-001.pdf", false),
      documentFile("doc-035.pdf")
    ])
    await page.waitForTimeout(2600)
    await shot("08-upload-progress")
    const cards = page.getByTestId("upload")
    for (const card of await cards.all()) {
      await expect(card.getByTestId("open-claim")).toBeVisible({ timeout: 30_000 })
    }
    await chooseFiles(page, [documentFile("doc-001.pdf", false)])
    await expect(cards.first().getByTestId("duplicate")).toBeVisible()
    await shot("09-upload-done", true)

    await page.goto("/evals")
    await expect(page.locator(".kpi")).toHaveCount(4)
    await shot("10-evals")
    await shot("10-evals-full", true)

    await resetStub(page, "empty")
    await page.reload()
    await expect(page.getByTestId("evals-empty")).toBeVisible()
    await shot("11-evals-empty")

    await page.goto("/claims/clm-26-0412")
    await page.getByRole("button", { name: "Reject" }).click()
    await page.getByTestId("reason").fill("The appliance was installed by an uncertified installer.")
    await shot("12-reject-dialog")

    await page.goto("/nope")
    await shot("13-not-found")
    expect(errors).toEqual([])
  })
}
