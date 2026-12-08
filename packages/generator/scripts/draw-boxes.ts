/**
 * Draws the ground-truth boxes of a document onto a copy of its page images,
 * for checking them by eye.
 *
 *   node scripts/draw-boxes.ts doc-004 [outDir=/tmp]
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { GroundTruth } from "@claim-intake/domain/GroundTruth"
import { Schema } from "effect"
import { dataDir } from "../src/catalog.ts"

const [id, outDir = "/tmp"] = process.argv.slice(2)
if (!id) {
  console.error("usage: node scripts/draw-boxes.ts <doc-id> [outDir]")
  process.exit(1)
}
const docs = join(dataDir, "documents")
const truth = Schema.decodeUnknownSync(GroundTruth)(JSON.parse(readFileSync(join(docs, `${id}.truth.json`), "utf8")))

for (let page = 1; page <= truth.pages; page++) {
  const base = join(outDir, `boxes-${id}-p${page}`)
  let image = `${base}-src.png`
  if (truth.mediaType === "application/pdf") {
    execFileSync("pdftoppm", [
      "-r",
      "100",
      "-png",
      "-f",
      String(page),
      "-l",
      String(page),
      "-singlefile",
      join(docs, truth.file),
      `${base}-src`
    ])
  } else {
    image = join(docs, truth.file)
  }
  const [w, h] = execFileSync("magick", ["identify", "-format", "%w %h", image], { encoding: "utf8" })
    .trim()
    .split(" ")
    .map(Number) as [number, number]
  const draws: Array<string> = []
  for (const [field, tb] of Object.entries(truth.boxes)) {
    if (tb.page !== page) continue
    const { x, y, width, height } = tb.box
    draws.push(
      "-draw",
      `rectangle ${Math.round(x * w)},${Math.round(y * h)} ${Math.round((x + width) * w)},${Math.round((y + height) * h)}`
    )
    draws.push("-draw", `text ${Math.round(x * w)},${Math.max(10, Math.round(y * h) - 2)} '${field}'`)
  }
  execFileSync("magick", [
    image,
    "-fill",
    "none",
    "-stroke",
    "#e0115f",
    "-strokewidth",
    "2",
    ...draws.filter((_, i) => i % 4 < 2),
    "-stroke",
    "none",
    "-fill",
    "#e0115f",
    "-pointsize",
    "11",
    ...draws.filter((_, i) => i % 4 >= 2),
    `${base}.png`
  ])
  console.log(`${base}.png`)
}
