import { describe, expect, it } from "@effect/vitest"
import fc from "fast-check"
import {
  identityTransform,
  iou,
  mapBoxToOriginal,
  mapBoxToPrepared,
  type PageTransform,
  unionBox
} from "../../src/document/Geometry.ts"
import { inkBox } from "../../src/document/InkBox.ts"

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
const close = (b: { x: number; y: number; width: number; height: number }) =>
  ({
    x: expect.closeTo(b.x, 9),
    y: expect.closeTo(b.y, 9),
    width: expect.closeTo(b.width, 9),
    height: expect.closeTo(b.height, 9)
  }) as unknown

describe("box helpers", () => {
  it("iou", () => {
    expect(iou(box(0, 0, 0.2, 0.2), box(0, 0, 0.2, 0.2))).toBeCloseTo(1, 9)
    expect(iou(box(0, 0, 0.2, 0.2), box(0.1, 0, 0.2, 0.2))).toBeCloseTo(1 / 3, 9)
    expect(iou(box(0, 0, 0.1, 0.1), box(0.5, 0.5, 0.1, 0.1))).toBe(0)
    expect(iou(box(0, 0, 0, 0), box(0, 0, 0, 0))).toBe(0)
  })

  it("unionBox", () => {
    expect(unionBox([box(0.1, 0.1, 0.1, 0.1), box(0.3, 0.05, 0.1, 0.1)])).toEqual(close(box(0.1, 0.05, 0.3, 0.15)))
  })
})

describe("page transform mapping", () => {
  const t = (rotation: 0 | 90 | 180 | 270, deskewAngle: number): PageTransform => {
    const [w, h] = [1000, 1400]
    const rotated = rotation === 90 || rotation === 270
    return {
      originalWidth: rotated ? h : w,
      originalHeight: rotated ? w : h,
      scale: 1,
      rotation,
      deskewAngle,
      preparedWidth: w,
      preparedHeight: h
    }
  }

  it("identity maps boxes to themselves", () => {
    const b = box(0.1, 0.2, 0.3, 0.05)
    expect(mapBoxToOriginal(identityTransform(100, 200), b)).toEqual(close(b))
  })

  it("undoes a clockwise quarter turn", () => {
    // The prepared page was rotated 90° clockwise from the original: the top
    // left of the prepared page was the bottom left of the original.
    const prepared = box(0, 0, 0.1, 0.1)
    const original = mapBoxToOriginal(t(90, 0), prepared)
    expect(original.x).toBeCloseTo(0, 9)
    expect(original.y).toBeCloseTo(0.9, 9)
    expect(original.width).toBeCloseTo(0.1, 9)
    expect(original.height).toBeCloseTo(0.1, 9)
  })

  it("undoes 180 and 270", () => {
    const b = box(0, 0, 0.1, 0.2)
    const o180 = mapBoxToOriginal(t(180, 0), b)
    expect([o180.x, o180.y]).toEqual([expect.closeTo(0.9, 9), expect.closeTo(0.8, 9)])
    const o270 = mapBoxToOriginal(t(270, 0), b)
    // 270° clockwise: prepared top-left was the original top-right.
    expect([o270.x, o270.y, o270.width, o270.height]).toEqual([
      expect.closeTo(0.8, 9),
      expect.closeTo(0, 9),
      expect.closeTo(0.2, 9),
      expect.closeTo(0.1, 9)
    ])
  })

  it("round-trips boxes through any transform (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<0 | 90 | 180 | 270>(0, 90, 180, 270),
        fc.double({ min: -8, max: 8, noNaN: true }),
        fc.double({ min: 0.1, max: 0.6, noNaN: true }),
        fc.double({ min: 0.1, max: 0.6, noNaN: true }),
        fc.double({ min: 0.01, max: 0.3, noNaN: true }),
        fc.double({ min: 0.005, max: 0.05, noNaN: true }),
        (rotation, angle, x, y, w, h) => {
          const tr = t(rotation, angle)
          const b = box(x, y, w, h)
          const there = mapBoxToPrepared(tr, b)
          const back = mapBoxToOriginal(tr, there)
          // A rotated box's bounding box grows, so the round trip contains the
          // original box and stays close to it for small angles.
          expect(back.x).toBeLessThanOrEqual(b.x + 1e-9)
          expect(back.y).toBeLessThanOrEqual(b.y + 1e-9)
          expect(back.x + back.width).toBeGreaterThanOrEqual(b.x + b.width - 1e-9)
          expect(back.y + back.height).toBeGreaterThanOrEqual(b.y + b.height - 1e-9)
          if (angle === 0) expect(iou(back, b)).toBeGreaterThan(0.999)
        }
      )
    )
  })
})

describe("inkBox", () => {
  // 20×10 white image with a dark 4×3 glyph at (5,5) and ink from a
  // neighbouring line at y=0, four blank rows above the glyph.
  const width = 20
  const height = 10
  const pixels = new Uint8Array(width * height).fill(255)
  for (let y = 5; y < 8; y++) for (let x = 5; x < 9; x++) pixels[y * width + x] = 0
  for (let x = 2; x < 4; x++) pixels[x] = 0
  const img = { width, height, pixels }

  it("shrinks a font box to the ink and ignores ink of a neighbouring line", () => {
    const b = inkBox(img, { x: 0, y: 0, width: 0.6, height: 0.9 })
    expect(b).toEqual(close({ x: 5 / 20, y: 5 / 10, width: 4 / 20, height: 3 / 10 }))
  })

  it("keeps the box when there is no ink", () => {
    const empty = { x: 0.7, y: 0.2, width: 0.2, height: 0.3 }
    expect(inkBox(img, empty)).toEqual(empty)
  })
})
