/**
 * Photo/scan degradation of page 1 of a rendered PDF. The page is rasterised
 * with pdftoppm, then warped with an ImageMagick perspective distortion whose
 * four control points we choose ourselves. The same homography maps the
 * ground-truth boxes, so boxes follow the pixels exactly; with a perspective
 * warp the axis-aligned hull of a warped box is still only approximate.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Degradation } from "@claim-intake/domain/GroundTruth"
import type { BBox } from "@claim-intake/domain/WarrantyClaim"
import { makeRng } from "./rng.ts"
import type { DegradeSpec } from "./scenarios.ts"

type Point = readonly [number, number]
export type Homography = readonly [number, number, number, number, number, number, number, number]

/** Solves the 8-parameter homography mapping `src[i]` to `dst[i]` (4 point pairs). */
export const solveHomography = (src: ReadonlyArray<Point>, dst: ReadonlyArray<Point>): Homography => {
  const a: Array<Array<number>> = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i] as Point
    const [u, w] = dst[i] as Point
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u])
    a.push([0, 0, 0, x, y, 1, -w * x, -w * y, w])
  }
  const n = 8
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) {
      if (Math.abs((a[r] as Array<number>)[col] as number) > Math.abs((a[pivot] as Array<number>)[col] as number))
        pivot = r
    }
    const tmp = a[col] as Array<number>
    a[col] = a[pivot] as Array<number>
    a[pivot] = tmp
    const row = a[col] as Array<number>
    const p = row[col] as number
    if (Math.abs(p) < 1e-12) throw new Error("degenerate homography")
    for (let c = col; c <= n; c++) row[c] = (row[c] as number) / p
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const other = a[r] as Array<number>
      const f = other[col] as number
      if (f === 0) continue
      for (let c = col; c <= n; c++) other[c] = (other[c] as number) - f * (row[c] as number)
    }
  }
  return a.map((r) => r[n] as number) as unknown as Homography
}

export const applyHomography = (h: Homography, [x, y]: Point): Point => {
  const d = h[6] * x + h[7] * y + 1
  return [(h[0] * x + h[1] * y + h[2]) / d, (h[3] * x + h[4] * y + h[5]) / d]
}

export interface DegradeResult {
  readonly width: number
  readonly height: number
  readonly degradation: Degradation
  /** Maps a normalised box on the source page to a normalised box on the output image. */
  readonly mapBox: (box: BBox) => BBox
}

const run = (cmd: string, args: ReadonlyArray<string>): string => execFileSync(cmd, args, { encoding: "utf8" })

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

export const degradePdfPage = (pdfPath: string, outPath: string, spec: DegradeSpec, seed: number): DegradeResult => {
  const rng = makeRng(seed)
  const dir = mkdtempSync(join(tmpdir(), "claim-degrade-"))
  try {
    const pagePng = join(dir, "page")
    run("pdftoppm", ["-r", String(spec.dpi), "-png", "-f", "1", "-l", "1", "-singlefile", pdfPath, pagePng])
    const [w, h] = run("magick", ["identify", "-format", "%w %h", `${pagePng}.png`])
      .trim()
      .split(" ")
      .map(Number) as [number, number]

    // Destination corners: keystone + jitter, then rotation, then translation into the canvas.
    const k = spec.perspective * w
    const jitter = () => (spec.perspective > 0 ? rng.float(-0.35, 0.35) * k : 0)
    const src: ReadonlyArray<Point> = [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h]
    ]
    const keyed: ReadonlyArray<Point> = [
      [k + jitter(), k * 0.4 + jitter()],
      [w - k + jitter(), k * 0.4 + jitter()],
      [w + jitter() * 0.5, h + jitter() * 0.5],
      [jitter() * 0.5, h + jitter() * 0.5]
    ]
    const scale = spec.style === "photo" ? 0.92 : 1
    const theta = (spec.rotationDeg * Math.PI) / 180
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    // Counter-clockwise on screen (y axis points down).
    const rotated = keyed.map(([x, y]): Point => {
      const dx = (x - w / 2) * scale
      const dy = (y - h / 2) * scale
      return [dx * cos + dy * sin, -dx * sin + dy * cos]
    })
    const margin = (spec.style === "photo" ? 0.05 : 0.015) * w
    const minX = Math.min(...rotated.map((p) => p[0]))
    const minY = Math.min(...rotated.map((p) => p[1]))
    const dst = rotated.map(([x, y]): Point => [x - minX + margin, y - minY + margin])
    const outW = Math.ceil(Math.max(...dst.map((p) => p[0])) + margin)
    const outH = Math.ceil(Math.max(...dst.map((p) => p[1])) + margin)
    const hom = solveHomography(src, dst)

    const controlPoints = src
      .map((s, i) => {
        const d = dst[i] as Point
        return `${s[0]},${s[1]} ${d[0].toFixed(3)},${d[1].toFixed(3)}`
      })
      .join("  ")
    const background = spec.style === "photo" ? rng.pick(["#5b4733", "#6d5a45", "#4a4f55", "#7a6a58"]) : "#ffffff"
    const args: Array<string> = [
      "-seed",
      String(seed % 1_000_000),
      `${pagePng}.png`,
      "-alpha",
      "off",
      "-background",
      background,
      "-virtual-pixel",
      "background",
      "-define",
      `distort:viewport=${outW}x${outH}+0+0`,
      "-distort",
      "Perspective",
      controlPoints,
      "+repage"
    ]
    if (spec.style === "photo") {
      // Warm phone-camera tint and uneven light.
      args.push("-fill", "#f3e6cc", "-colorize", "7%")
      if (spec.shadow) {
        const angle = rng.int(0, 359)
        const dark = rng.int(52, 66)
        args.push(
          "(",
          "-size",
          `${outW}x${outH}`,
          "-define",
          `gradient:angle=${angle}`,
          `gradient:gray100-gray${dark}`,
          ")",
          "-compose",
          "multiply",
          "-composite",
          "-compose",
          "over"
        )
      }
    } else {
      args.push("-colorspace", "Gray")
    }
    if (spec.lowContrast) args.push("+level", spec.style === "photo" ? "12%,88%" : "10%,92%")
    if (spec.blur > 0) args.push("-blur", `0x${spec.blur}`)
    if (spec.style === "photo") args.push("-attenuate", "0.35", "+noise", "Gaussian")
    if (spec.format === "jpg") {
      args.push("-sampling-factor", "4:2:0", "-strip", "-quality", String(spec.quality), outPath)
    } else {
      args.push("-strip", "-depth", "8", "-define", "png:compression-level=9", outPath)
    }
    run("magick", args)

    const mapBox = (box: BBox): BBox => {
      const corners: ReadonlyArray<Point> = [
        [box.x * w, box.y * h],
        [(box.x + box.width) * w, box.y * h],
        [(box.x + box.width) * w, (box.y + box.height) * h],
        [box.x * w, (box.y + box.height) * h]
      ].map((p) => applyHomography(hom, p as unknown as Point))
      const x0 = clamp01(Math.min(...corners.map((p) => p[0])) / outW)
      const y0 = clamp01(Math.min(...corners.map((p) => p[1])) / outH)
      const x1 = clamp01(Math.max(...corners.map((p) => p[0])) / outW)
      const y1 = clamp01(Math.max(...corners.map((p) => p[1])) / outH)
      return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
    }

    return {
      width: outW,
      height: outH,
      degradation: {
        rotationDeg: spec.rotationDeg,
        perspective: spec.perspective > 0,
        shadow: spec.style === "photo" && spec.shadow,
        blur: spec.blur,
        jpegQuality: spec.format === "jpg" ? spec.quality : null,
        lowContrast: spec.lowContrast
      },
      mapBox
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
