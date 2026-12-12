/** pnpm media — capture a single review with the real app and recorded model outputs. */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { chromium, expect, type Locator, type Page } from "@playwright/test"
import { repoRoot, sh, startServer } from "./server.ts"
import { chooseFiles, documentFile, usePreferences, waitUntilDone } from "./support.ts"

const media = join(repoRoot, "media")
const work = join(repoRoot, "var", "walkthrough")
const port = 8296
const base = `http://localhost:${port}`

const capture = async (page: Page) => {
  const shot = (name: string) => page.screenshot({ path: join(work, `${name}.png`), animations: "disabled" })
  const centre = async (locator: Locator) => {
    await locator.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
  }

  await usePreferences(page, { user: "hanne", theme: "light" })
  await page.goto(`${base}/upload`)
  await chooseFiles(page, [documentFile("doc-003.pdf")])
  const card = page.getByTestId("upload")
  await waitUntilDone(card)
  await expect(card).toContainText("Waiting for review")
  await shot("upload")
  await card.getByTestId("open-claim").click()
  await expect(page.getByTestId("state")).toContainText("Waiting for review")
  await expect(page.locator(".claim-meta")).toContainText("€2,180.00")
  await expect(page.locator(".rules .rule-pass")).toHaveCount(7)
  await page.locator(".page-frame img").evaluate((image: HTMLImageElement) => image.decode())

  for (const path of ["serialNumber", "totalAmount"]) {
    const field = page.locator(`.field[data-path="${path}"]`)
    await centre(field)
    await field.hover()
    await shot(`${path}-hover`)
    await field.click()
    await expect(page.locator(`.box[data-path="${path}"]`)).toHaveClass(/is-focused/)
    // Let the document viewer finish its smooth zoom and scroll.
    await page.waitForTimeout(900)
    await shot(path)
  }

  await page.getByRole("button", { name: "Dark theme" }).click()
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "dark")
  await shot("review-dark")
  await page.getByRole("button", { name: "Light theme" }).click()
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "light")
  await centre(page.locator(".reasons"))
  await shot("policy")
  await page.getByRole("button", { name: "Fit" }).click()
  await page.evaluate(() => window.scrollTo(0, 0))
  const approve = page.getByRole("button", { name: "Approve", exact: true })
  await shot("review")
  await approve.click()
  await expect(page.getByTestId("four-eyes")).toContainText("Approved by Hanne", { timeout: 30_000 })
  await expect(approve).toHaveCount(0)
  await page.getByRole("button", { name: "Dismiss", exact: true }).click()
  await shot("handoff")
  await page.getByLabel("Acting as").selectOption("mathieu")
  await expect(approve).toBeVisible()
  await shot("manager")
  await approve.click()
  await expect(page.getByTestId("state")).toHaveText("Approved", { timeout: 30_000 })
  const timeline = page.locator(".timeline-card")
  await expect(timeline).toContainText("Closed: approved")
  await expect(timeline).toContainText("hannah@brusselsheat.example")
  await expect(timeline).toContainText("Local demo case saved in Postgres")
  await centre(timeline.locator(".event-crm_case"))
  await shot("closed")

  await page.goto(base)
  await expect(page.locator("table.claims tbody tr").first()).toContainText("Approved")
  await shot("claims")
  await page.goto(`${base}/evals`)
  await expect(page.getByTestId("wrong-auto-B")).toBeVisible()
  await shot("evals")
}

// Crops are in CSS pixels from the fixed viewport above. Only the captions
// and pointer are drawn here. Every panel is a capture of the running app.
const scenes = [
  ["upload", "Intake", "Hannah Morgan claims €2,180 for a compressor repair.", [164, 434, 952, 306], 4, [1034, 693]],
  [
    "serialNumber",
    "Evidence",
    "Hanne checks the serial number against the original form.",
    [114, 223, 937, 363],
    5,
    [989, 400]
  ],
  [
    "totalAmount",
    "Invoice",
    "€1,840 for the compressor plus €340 for labour totals €2,180.",
    [138, 197, 933, 398],
    5,
    [972, 400]
  ],
  ["policy", "Decision", "All seven checks pass. Claims over €1,500 need two approvals.", [679, 59, 590, 428], 5],
  ["review", "First approval", "Hanne approves the repair. The claim stays open.", [0, 0, 1280, 570], 4, [1219, 146]],
  [
    "handoff",
    "Handoff",
    "Only a different reviewer with the manager role can finish.",
    [0, 0, 1280, 570],
    3,
    [1200, 28]
  ],
  [
    "manager",
    "Second approval",
    "Mathieu reviews the same claim and gives the second approval.",
    [0, 0, 1280, 570],
    5,
    [1219, 160]
  ],
  [
    "closed",
    "Approved",
    "The timeline records both approvals, a local case and a Mailpit email.",
    [680, 200, 588, 380],
    6
  ]
] as const

const render = async (page: Page) => {
  const frames: string[] = []
  for (const [i, [name, stage, caption, [left, top, width, height], duration, point]] of scenes.entries()) {
    const zoom = Math.min(912 / width, 400 / height)
    const source = (file: string) =>
      `data:image/png;base64,${readFileSync(join(work, file + ".png")).toString("base64")}`
    const field = name === "serialNumber" || name === "totalAmount"
    await page.setContent(`<style>
      body { margin:0; color:white; background:#0d2835; font:16px Arial,sans-serif; }
      header { margin:21px 24px 0; display:flex; justify-content:space-between; color:#9fbac4; }
      b { color:#74e9ce; letter-spacing:1.6px; text-transform:uppercase; }
      h1 { margin:10px 24px 0; font-size:26px; letter-spacing:-.4px; }
      main { height:438px; display:grid; place-items:center; }
      section { position:relative; border-radius:11px; overflow:hidden; background:white;
        width:${width * zoom}px; height:${height * zoom}px; }
      img { position:absolute; width:${1280 * zoom}px; left:${-left * zoom}px; top:${-top * zoom}px }
      svg { position:absolute; filter: drop-shadow(0 2px 2px #1236); }
      footer { position:absolute; bottom:0; height:5px; background:#57d3bc; width:${(100 * (i + 1)) / scenes.length}% }
    </style>
    <header><b>0${i + 1} &nbsp; / &nbsp; ${stage}</b>Calora &nbsp; · &nbsp; Fictional claim &nbsp; · &nbsp; Model replay</header>
    <h1>${caption}</h1>
    <main><section><img src="${source(field ? name + "-hover" : name)}">
    <svg width="26" height="32" style="display:none"><path d="M2 2L22 18L13 19L18 28L13 30L8 21L2 27Z" fill="#122d3a" stroke="white" stroke-width="2"/></svg>
    </section></main><footer></footer>`)
    const frame = async (label: string, seconds: number) => {
      const file = `${name}-${label}.png`
      await page.screenshot({ path: join(work, file) })
      frames.push(`file '${file}'\nduration ${seconds}`)
    }
    await frame("start", point ? (field ? 0.4 : duration - 1.2) : duration)
    if (!point) continue
    for (let step = 1; step <= 8; step++) {
      const distance = (1 - step / 8) ** 2
      await page.locator("svg").evaluate(
        (node, coords) => {
          node.setAttribute("style", `left:${coords.x}px;top:${coords.y}px`)
        },
        { x: (point[0] - left) * zoom - 100 * distance, y: (point[1] - top) * zoom + 42 * distance }
      )
      await frame(String(step), step === 8 ? 0.5 : 0.1)
    }
    if (field) {
      await page.locator("img").evaluate(async (img: HTMLImageElement, src) => {
        img.src = src
        await img.decode()
      }, source(name))
      await frame("focused", duration - 1.6)
    }
  }
  const list = join(work, "frames.txt")
  writeFileSync(list, frames.join("\n") + "\nfile 'closed-start.png'\n")
  const ffmpeg = (args: string[]) => sh("ffmpeg", ["-y", "-loglevel", "error", ...args])
  const video = join(media, "demo.mp4")
  ffmpeg([
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-vf",
    "fps=20",
    "-t",
    String(scenes.reduce((sum, scene) => sum + scene[4], 0)),
    "-c:v",
    "libx264",
    "-crf",
    "15",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    video
  ])
  ffmpeg([
    "-i",
    video,
    "-vf",
    "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
    join(media, "demo.gif")
  ])
  copyFileSync(join(work, "totalAmount.png"), join(media, "review.png"))
  copyFileSync(join(work, "handoff.png"), join(media, "four-eyes.png"))
  for (const file of ["upload.png", "review-dark.png", "claims.png", "evals.png"]) {
    copyFileSync(join(work, file), join(media, file))
  }
}

mkdirSync(work, { recursive: true })
mkdirSync(media, { recursive: true })
const stop = await startServer({
  port,
  database: "claims_media",
  storageDir: join(work, "storage")
})
try {
  const browser = await chromium.launch()
  try {
    await capture(await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 }))
    await render(await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2 }))
  } finally {
    await browser.close()
  }
} finally {
  await stop()
}
