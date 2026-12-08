/**
 * Pure geometry for normalised page boxes (fractions 0..1 of the page width
 * and height, origin top-left) and the transform that page preparation
 * applies (quarter-turn rotation, then a small deskew rotation about the page
 * centre that keeps the canvas size).
 */
import type { BBox } from "@claim-intake/domain/WarrantyClaim"

export type QuarterTurn = 0 | 90 | 180 | 270

/**
 * The geometric transform from an original page image to the prepared page
 * image. Applied in this order:
 *
 * 1. uniform `scale` (resize; doesn't change normalised coordinates),
 * 2. `rotation`: clockwise quarter turn (ImageMagick `-rotate`),
 * 3. `deskewAngle`: clockwise rotation in degrees about the image centre,
 *    canvas size unchanged (ImageMagick `-distort SRT`).
 */
export interface PageTransform {
  readonly originalWidth: number
  readonly originalHeight: number
  readonly scale: number
  readonly rotation: QuarterTurn
  readonly deskewAngle: number
  readonly preparedWidth: number
  readonly preparedHeight: number
}

export const identityTransform = (width: number, height: number): PageTransform => ({
  originalWidth: width,
  originalHeight: height,
  scale: 1,
  rotation: 0,
  deskewAngle: 0,
  preparedWidth: width,
  preparedHeight: height
})

export interface Point {
  readonly x: number
  readonly y: number
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

export const boxCorners = (b: BBox): ReadonlyArray<Point> => [
  { x: b.x, y: b.y },
  { x: b.x + b.width, y: b.y },
  { x: b.x, y: b.y + b.height },
  { x: b.x + b.width, y: b.y + b.height }
]

/** Axis-aligned bounding box of points, clamped to the page. */
export const boundingBox = (points: ReadonlyArray<Point>): BBox => {
  const xs = points.map((p) => clamp01(p.x))
  const ys = points.map((p) => clamp01(p.y))
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

export const unionBox = (boxes: ReadonlyArray<BBox>): BBox => boundingBox(boxes.flatMap(boxCorners))

export const boxArea = (b: BBox) => Math.max(0, b.width) * Math.max(0, b.height)

export const intersectionArea = (a: BBox, b: BBox) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/** Intersection over union of two boxes (0 when both are empty). */
export const iou = (a: BBox, b: BBox) => {
  const inter = intersectionArea(a, b)
  const union = boxArea(a) + boxArea(b) - inter
  return union > 0 ? inter / union : 0
}

const rotateAbout = (p: Point, c: Point, degrees: number): Point => {
  // Clockwise in image coordinates (y points down).
  const r = (degrees * Math.PI) / 180
  const cos = Math.cos(r)
  const sin = Math.sin(r)
  const dx = p.x - c.x
  const dy = p.y - c.y
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos }
}

/** Size of the scaled original page before the quarter turn. */
const unrotatedSize = (t: PageTransform) =>
  t.rotation === 90 || t.rotation === 270
    ? { width: t.preparedHeight, height: t.preparedWidth }
    : { width: t.preparedWidth, height: t.preparedHeight }

/** Map a point in prepared-page pixels back to normalised original-page coordinates. */
const preparedPxToOriginal = (t: PageTransform, p: Point): Point => {
  const centre = { x: t.preparedWidth / 2, y: t.preparedHeight / 2 }
  const q = t.deskewAngle === 0 ? p : rotateAbout(p, centre, -t.deskewAngle)
  const s = unrotatedSize(t)
  switch (t.rotation) {
    case 0:
      return { x: q.x / s.width, y: q.y / s.height }
    case 90:
      // forward: (x, y) -> (H - y, x)
      return { x: q.y / s.width, y: (s.height - q.x) / s.height }
    case 180:
      return { x: (s.width - q.x) / s.width, y: (s.height - q.y) / s.height }
    case 270:
      // forward: (x, y) -> (y, W - x)
      return { x: (s.width - q.y) / s.width, y: q.x / s.height }
  }
}

/** Map a normalised original-page point to prepared-page pixels. */
const originalToPreparedPx = (t: PageTransform, p: Point): Point => {
  const s = unrotatedSize(t)
  const x = p.x * s.width
  const y = p.y * s.height
  const q: Point =
    t.rotation === 0
      ? { x, y }
      : t.rotation === 90
        ? { x: s.height - y, y: x }
        : t.rotation === 180
          ? { x: s.width - x, y: s.height - y }
          : { x: y, y: s.width - x }
  const centre = { x: t.preparedWidth / 2, y: t.preparedHeight / 2 }
  return t.deskewAngle === 0 ? q : rotateAbout(q, centre, t.deskewAngle)
}

/**
 * Map a normalised box on the prepared page back to the original page. The
 * result is the axis-aligned bounding box of the mapped corners (a deskew
 * rotation turns the box into a slightly rotated quadrilateral).
 */
export const mapBoxToOriginal = (t: PageTransform, box: BBox): BBox =>
  boundingBox(
    boxCorners(box).map((c) => preparedPxToOriginal(t, { x: c.x * t.preparedWidth, y: c.y * t.preparedHeight }))
  )

/** Map a normalised original-page box onto the prepared page (inverse of `mapBoxToOriginal`). */
export const mapBoxToPrepared = (t: PageTransform, box: BBox): BBox =>
  boundingBox(
    boxCorners(box).map((c) => {
      const p = originalToPreparedPx(t, c)
      return { x: p.x / t.preparedWidth, y: p.y / t.preparedHeight }
    })
  )
