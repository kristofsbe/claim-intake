import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, type Page } from "@playwright/test"

export const shots = "/tmp/claim-intake-ui-full"
mkdirSync(shots, { recursive: true })

/** The stub by default; the real API when E2E_API_URL is set. */
export const apiUrl = process.env.E2E_API_URL ?? "http://localhost:8280"
export const onStub = process.env.E2E_API_URL === undefined

const documentsDir = join(import.meta.dirname, "..", "..", "..", "data", "documents")

/**
 * A generated document from `data/documents/`. With `unique`, a trailer after
 * `%%EOF` (ignored by PDF readers) makes the bytes new, so the upload isn't a
 * duplicate; the stub still recognises the document by its file name. Not for
 * the real server in fake LLM mode, which knows documents by their SHA-256.
 */
export const documentFile = (name: string, unique = false) => {
  const bytes = readFileSync(join(documentsDir, name))
  const trailer = unique
    ? Buffer.from(`\n%e2e-${Date.now()}-${Math.random().toString(36).slice(2)}\n`)
    : Buffer.alloc(0)
  const mimeType = name.endsWith(".pdf") ? "application/pdf" : name.endsWith(".png") ? "image/png" : "image/jpeg"
  return { name, mimeType, buffer: Buffer.concat([bytes, trailer]) }
}

/**
 * Restores the stub's fixtures and in-memory ground-truth labels (and picks its
 * eval reports, and whether label editing is on); a no-op on the real stack.
 */
export const resetStub = async (
  page: Page,
  evals: "empty" | "sample" = "empty",
  options: { readonly labelEditing?: boolean } = {}
) => {
  if (!onStub) return
  const query = new URLSearchParams()
  if (evals === "sample") query.set("evals", "sample")
  if (options.labelEditing !== undefined) query.set("labelEditing", options.labelEditing ? "1" : "0")
  const search = query.size === 0 ? "" : `?${query}`
  const response = await page.request.post(`${apiUrl}/__reset${search}`)
  expect(response.ok()).toBe(true)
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
    // A refused decision (409) is part of the four-eyes flow, not an error.
    if (/status of 409/.test(m.text())) return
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
