/**
 * Draws one claim-form page per fixture claim with ImageMagick, using the same
 * cells the stub API derives its evidence boxes from.
 *
 *   node dev/make-pages.ts   (needs `magick` on the PATH)
 */

import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getFieldValue, type WarrantyClaim } from "@claim-intake/domain"
import { claimFixtures, pageText } from "./fixtures/claims.ts"
import {
  cells,
  fieldRect,
  fitValue,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  sections,
  VALUE_FONT_SIZE,
  valueOrigin
} from "./fixtures/layout.ts"

const fonts = "/usr/share/fonts/liberation"
const SANS = `${fonts}/LiberationSans-Regular.ttf`
const SANS_BOLD = `${fonts}/LiberationSans-Bold.ttf`
const MONO = `${fonts}/LiberationMono-Regular.ttf`
const out = join(import.meta.dirname, "fixtures", "pages")
mkdirSync(out, { recursive: true })

const q = (s: string) => `'${s.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`

const draw = (values: WarrantyClaim | null, ref: string): string => {
  const mvg: Array<string> = []
  const text = (font: string, size: number, fill: string, x: number, y: number, s: string) =>
    mvg.push(`font ${q(font)} font-size ${size} fill ${q(fill)} stroke none text ${x},${y} ${q(s)}`)

  // Header band.
  mvg.push(`fill '#1f4e5f' stroke none rectangle 0,0 ${PAGE_WIDTH},18`)
  mvg.push(`fill '#e8f0f2' stroke none roundrectangle 80,52 140,112 10,10`)
  text(SANS_BOLD, 34, "#1f4e5f", 95, 95, "C")
  text(SANS_BOLD, 36, "#1f4e5f", 160, 92, "CALORA SERVICES")
  text(SANS, 19, "#4a5a60", 160, 122, "Warranty claim form  ·  Garantieaanvraag  ·  Demande de garantie")
  text(SANS, 15, "#6b7a80", 935, 72, "Form WC-3 · rev. 2026-01")
  mvg.push(`fill none stroke '#9aa8ad' stroke-width 1.5 rectangle 935,84 1160,124`)
  text(SANS, 13, "#6b7a80", 943, 100, "Reference (office use)")
  text(MONO, 18, "#20364a", 943, 119, ref)
  mvg.push(`stroke '#1f4e5f' stroke-width 2 line 80,160 1160,160`)
  text(
    SANS,
    15,
    "#6b7a80",
    80,
    181,
    "Please complete in block capitals or fill in digitally. Attach the installer invoice."
  )

  for (const section of sections) {
    text(SANS_BOLD, 21, "#1f4e5f", 80, section.y, section.title)
    mvg.push(`stroke '#c9d3d6' stroke-width 1 line 80,${section.y + 10} 1160,${section.y + 10}`)
  }

  for (const cell of cells) {
    if (cell.label !== "") text(SANS, 15, "#5b6b70", cell.x, cell.y, cell.label)
    const r = fieldRect(cell)
    mvg.push(
      `fill '#fbfcfc' stroke '#a9b6ba' stroke-width 1.2 rectangle ${r.x},${r.y} ${r.x + r.width},${r.y + r.height}`
    )
    const value = values === null ? null : getFieldValue(values, cell.path)
    if (value !== null) {
      const o = valueOrigin(cell)
      text(MONO, VALUE_FONT_SIZE, "#1d3c8f", o.x, o.y, fitValue(cell, pageText(cell.path, value)))
    }
  }

  // Declaration and signature.
  text(SANS_BOLD, 21, "#1f4e5f", 80, 1345, "5. Declaration")
  mvg.push(`stroke '#c9d3d6' stroke-width 1 line 80,1355 1160,1355`)
  const lines = [
    "I declare that the information above is correct and that the appliance was installed and",
    "maintained by a certified installer. Calora Services may contact the manufacturer and the",
    "installer to verify this claim. Replaced parts must be kept for 60 days."
  ]
  lines.forEach((l, i) => {
    text(SANS, 17, "#3f4f55", 80, 1395 + i * 27, l)
  })
  text(SANS, 15, "#5b6b70", 80, 1520, "Signature")
  mvg.push(`stroke '#a9b6ba' stroke-width 1.2 line 80,1600 560,1600`)
  if (values !== null) {
    mvg.push(
      `fill none stroke '#1d3c8f' stroke-width 2.4 path 'M 110,1585 C 140,1530 165,1600 190,1560 S 240,1540 255,1580 C 270,1610 300,1540 330,1565 S 380,1590 420,1555'`
    )
  }
  text(SANS, 15, "#5b6b70", 640, 1520, "Place and date")
  mvg.push(`stroke '#a9b6ba' stroke-width 1.2 line 640,1600 1160,1600`)
  if (values?.failureDate) text(MONO, 22, "#1d3c8f", 652, 1588, `Gent, ${pageText("failureDate", values.failureDate)}`)

  mvg.push(`stroke '#1f4e5f' stroke-width 1 line 80,1680 1160,1680`)
  text(
    SANS,
    14,
    "#6b7a80",
    80,
    1706,
    "Calora Services NV · Industrieweg 12, 9000 Gent · BE 0712.345.678 · warranty@calora.example · +32 9 210 40 40"
  )
  return mvg.join("\n")
}

for (const claim of claimFixtures) {
  const mvgPath = join(tmpdir(), `${claim.summary.id}.mvg`)
  writeFileSync(mvgPath, draw(claim.extraction?.values ?? null, claim.summary.id.toUpperCase()))
  const png = join(out, `${claim.summary.id}-1.png`)
  execFileSync("magick", [
    "-size",
    `${PAGE_WIDTH}x${PAGE_HEIGHT}`,
    "xc:#fdfdf9",
    "-draw",
    `@${mvgPath}`,
    // A slightly soft scan look; no rotation, so the boxes stay exact.
    "-blur",
    "0x0.4",
    "-dither",
    "None",
    "-colors",
    "48",
    "-colorspace",
    "sRGB",
    "-depth",
    "8",
    "-strip",
    png
  ])
  rmSync(mvgPath)
  console.log("wrote", png)
}
