/**
 * `pnpm media`: re-records the README screenshots and demo GIF.
 *
 * Self-contained: builds the web app, creates a fresh database
 * (`claims_media`), seeds it, starts its own server on :8296 serving the
 * built app, drives "Play demo" and a four-eyes approval with Playwright
 * (video on), then converts the video to `media/demo.gif` with ffmpeg.
 *
 * LLM mode: `replay` (the recorded model outputs). Override with LLM_MODE.
 * Needs: Postgres on :5442 and Mailpit on :1225 (docker compose), ffmpeg,
 * Playwright's Chromium.
 */

import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { chromium, type Page } from "@playwright/test"
import { repoRoot, sh, startServer } from "./server.ts"

const mediaDir = join(repoRoot, "media")
const work = join(repoRoot, "var", "media")
const PORT = 8296
const base = `http://localhost:${PORT}`

const llmMode = process.env.LLM_MODE || "replay"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const until = async (check: () => Promise<boolean>, timeoutMs: number, what: string) => {
  const started = Date.now()
  while (!(await check().catch(() => false))) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out: ${what}`)
    await sleep(300)
  }
}

const claims = async () =>
  (await (await fetch(`${base}/v1/claims`)).json()) as Array<{
    id: string
    fileName: string
    state: string
    flags: { reminded: boolean; escalated: boolean }
  }>

/** Clicks a field and pauses so the zoom is visible in the recording. */
const focusField = async (page: Page, path: string, pause = 1400) => {
  const field = page.locator(`.field[data-path="${path}"]`)
  if ((await field.count()) === 0) return
  await field.first().click()
  await sleep(pause)
}

const main = async () => {
  mkdirSync(mediaDir, { recursive: true })
  rmSync(work, { recursive: true, force: true })
  mkdirSync(join(work, "video"), { recursive: true })

  const stopServer = await startServer({
    port: PORT,
    database: "claims_media",
    storageDir: join(work, "storage"),
    llmMode
  })
  try {
    const browser = await chromium.launch()
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      recordVideo: { dir: join(work, "video"), size: { width: 1280, height: 800 } }
    })
    // Seed only on the first start: the switch to dark below must survive navigation.
    await context.addInitScript(() => {
      if (localStorage.getItem("claim-intake/preferences") === null)
        localStorage.setItem("claim-intake/preferences", JSON.stringify({ user: "hanne", theme: "light" }))
    })
    const page = await context.newPage()

    // 1. The list, then "Play demo": eight documents arrive a few seconds apart.
    await page.goto(base)
    await page.getByRole("button", { name: "Play demo" }).click()
    await until(async () => (await claims()).length >= 3, 30_000, "first claims")
    await sleep(6000)

    // 2. The review screen of the four-eyes claim: fields and their boxes.
    await until(
      async () => (await claims()).some((c) => c.fileName === "doc-003.pdf" && c.state === "waiting_review"),
      90_000,
      "four-eyes claim waiting"
    )
    const fourEyes = (await claims()).find((c) => c.fileName === "doc-003.pdf")!
    await page.goto(`${base}/claims/${fourEyes.id}`)
    await page.locator(".page-frame img").waitFor()
    await until(async () => (await page.locator(".page-frame .box").count()) > 5, 20_000, "boxes")
    await sleep(1200)
    await focusField(page, "serialNumber")
    await focusField(page, "installDate")
    await focusField(page, "totalAmount")
    await page.screenshot({ path: join(mediaDir, "review.png") })

    // 3. Four-eyes: Hanne approves, can't approve again, Mathieu gives the second approval.
    await page.getByRole("button", { name: "Approve", exact: true }).click()
    await until(
      async () => (await claims()).some((c) => c.id === fourEyes.id && c.state === "waiting_second_approval"),
      30_000,
      "second approval wait"
    )
    await page
      .getByText(/waiting for a manager's second approval/i)
      .first()
      .waitFor({ timeout: 20_000 })
    // Hanne has no buttons now; the hint says a manager must give the second approval.
    await page
      .locator(".action-hint")
      .getByText(/needs a warranty manager/i)
      .waitFor({ timeout: 20_000 })
    await page.locator(".action-hint").scrollIntoViewIfNeeded()
    await sleep(1800)
    await page.screenshot({ path: join(mediaDir, "four-eyes.png") })
    await page.getByLabel("Acting as").selectOption("mathieu")
    await sleep(800)
    await page.getByRole("button", { name: "Approve", exact: true }).click()
    await until(
      async () => (await claims()).some((c) => c.id === fourEyes.id && c.state === "closed"),
      30_000,
      "four-eyes claim closed"
    )
    await sleep(2500)

    // 4. Back to the list: reminders and an escalation have fired by now.
    await page.goto(base)
    await until(async () => (await claims()).some((c) => c.flags.escalated), 120_000, "an escalation")
    await sleep(2500)
    await page.screenshot({ path: join(mediaDir, "claims.png") })

    // 5. Stills that aren't in the GIF.
    await page.goto(`${base}/evals`)
    await sleep(1500)
    await page.screenshot({ path: join(mediaDir, "evals.png") })
    await page.goto(`${base}/upload`)
    await sleep(800)
    await page.screenshot({ path: join(mediaDir, "upload.png") })
    await page.evaluate(() =>
      localStorage.setItem("claim-intake/preferences", JSON.stringify({ user: "hanne", theme: "dark" }))
    )
    const review = (await claims()).find((c) => c.state === "waiting_review")
    if (review) {
      await page.goto(`${base}/claims/${review.id}`)
      await page.locator(".page-frame img").waitFor()
      await sleep(1500)
      await focusField(page, "serialNumber", 1200)
      await page.screenshot({ path: join(mediaDir, "review-dark.png") })
    }

    await context.close()
    await browser.close()

    // 6. Video → GIF: 2.5× speed, 6 fps, 720 px wide, 96-colour palette.
    const video = readdirSync(join(work, "video")).find((f) => f.endsWith(".webm"))
    if (!video) throw new Error("No video recorded")
    const gif = join(mediaDir, "demo.gif")
    sh("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      join(work, "video", video),
      "-vf",
      "setpts=0.4*PTS,fps=6,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
      gif
    ])
    console.log(
      `Wrote ${gif} (${(statSync(gif).size / 1024 / 1024).toFixed(1)} MB) and screenshots in media/ (LLM_MODE=${llmMode})`
    )
  } finally {
    await stopServer()
  }
}

await main()
