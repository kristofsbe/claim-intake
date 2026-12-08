import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, type Locator, type Page } from "@playwright/test"

export const shots = "/tmp/claim-intake-e2e"
mkdirSync(shots, { recursive: true })

const documentsDir = join(import.meta.dirname, "..", "..", "..", "data", "documents")

/** A generated document from `data/documents/`, as it is: fake LLM mode knows it by its SHA-256. */
export const documentFile = (name: string) => {
  const mimeType = name.endsWith(".pdf") ? "application/pdf" : name.endsWith(".png") ? "image/png" : "image/jpeg"
  return { name, mimeType, buffer: readFileSync(join(documentsDir, name)) }
}

/** Seeds the stored preferences before the app first starts (later reloads keep what the app stored). */
export const usePreferences = async (page: Page, preferences: { user?: string; theme?: string }) => {
  await page.addInitScript((p) => {
    if (localStorage.getItem("claim-intake/preferences") === null) {
      localStorage.setItem("claim-intake/preferences", JSON.stringify({ user: "hanne", theme: "light", ...p }))
    }
  }, preferences)
}

/** Collects page errors and framework error logs, to assert none happened. */
export const collectErrors = (page: Page) => {
  const errors: Array<string> = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => {
    if (m.type() === "error" || /\bERROR\b/.test(m.text())) errors.push(m.text())
  })
  return errors
}

/** Uploads files through the "Choose files" button's picker. */
export const chooseFiles = async (page: Page, files: ReadonlyArray<ReturnType<typeof documentFile>>) => {
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Choose files" }).click()
  await (await chooser).setFiles([...files])
}

/** Waits until an upload card is through the workflow up to the first wait (or closed). */
export const waitUntilDone = async (card: Locator) => {
  await expect(card.getByTestId("open-claim")).toBeVisible({ timeout: 90_000 })
}

/** Uploads one dataset document on the upload page and opens its claim once the workflow waits or closes. */
export const uploadAndOpen = async (page: Page, name: string) => {
  await page.goto("/upload")
  await chooseFiles(page, [documentFile(name)])
  const card = page.getByTestId("upload").filter({ hasText: name })
  await waitUntilDone(card)
  await expect(card.getByTestId("duplicate")).toHaveCount(0)
  await card.getByTestId("open-claim").click()
  await expect(page).toHaveURL(/\/claims\/[^/]+$/)
  await expect(page.getByTestId("state")).toBeVisible()
}
