/**
 * Error analysis: how an eval run's values and located boxes compare with the
 * ground truth, field by field.
 *
 * - Values: IDs compare exactly after trimming and ignoring case; amounts and
 *   hours numerically; everything else as normalised text (case, accents,
 *   whitespace and punctuation ignored).
 * - Boxes: a miss when the run has no box for a field the truth has on the
 *   page, the box is on another page, or IoU < 0.5.
 */
import type { BBox, Comparison, LocatedBox, TruthBox, WarrantyClaim } from "@claim-intake/domain"
import { getFieldValue, numericFields, type ScalarField } from "@claim-intake/domain"

export const BOX_HIT_IOU = 0.5

const idFields: ReadonlySet<string> = new Set([
  "serialNumber",
  "installerVat",
  "invoiceNumber",
  "errorCode",
  "model",
  "submitterEmail"
])

export const isIdField = (path: string) => idFields.has(path) || path.endsWith(".partNumber")
export const isNumericField = (path: string) => numericFields.has(path as ScalarField) || path.endsWith(".amount")

const normalise = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[.,;:!?'"`()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const toNumber = (v: string | number): number | null => {
  if (typeof v === "number") return v
  const n = Number(v.replace(/\s|€/g, "").replace(",", "."))
  return Number.isFinite(n) ? n : null
}

/** Whether two values of the field at `path` mean the same. */
export const sameValue = (path: string, a: string | number | null, b: string | number | null): boolean => {
  const empty = (v: string | number | null) => v === null || (typeof v === "string" && v.trim() === "")
  if (empty(a) || empty(b)) return empty(a) && empty(b)
  if (isNumericField(path)) {
    const x = toNumber(a!)
    const y = toNumber(b!)
    return x !== null && y !== null && Math.abs(x - y) < 0.005
  }
  if (isIdField(path)) return String(a).trim().toLowerCase() === String(b).trim().toLowerCase()
  return normalise(String(a)) === normalise(String(b))
}

/** Intersection over union of two boxes on the same page. */
export const iou = (a: BBox, b: BBox): number => {
  const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const hgt = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  const inter = w * hgt
  const union = a.width * a.height + b.width * b.height - inter
  return union <= 0 ? 0 : inter / union
}

export type BoxStatus =
  /** The truth has no box for this field (not on the page). */
  | { readonly _tag: "none" }
  | { readonly _tag: "hit"; readonly iou: number }
  | { readonly _tag: "miss"; readonly iou: number | null; readonly reason: "missing" | "other_page" | "low_iou" }

export const boxStatus = (truth: TruthBox | undefined, located: LocatedBox | null | undefined): BoxStatus => {
  if (truth === undefined) return { _tag: "none" }
  if (located == null) return { _tag: "miss", iou: null, reason: "missing" }
  if (located.page !== truth.page) return { _tag: "miss", iou: 0, reason: "other_page" }
  const overlap = iou(truth.box, located.box)
  return overlap >= BOX_HIT_IOU ? { _tag: "hit", iou: overlap } : { _tag: "miss", iou: overlap, reason: "low_iou" }
}

export interface FieldComparison {
  readonly path: string
  /** The run's value; undefined when the run has no values (the OCR report locates the true values). */
  readonly compared: string | number | null | undefined
  readonly valueMismatch: boolean
  readonly box: BoxStatus
}

/** Compares one field of the (possibly edited) truth with a run. */
export const compareField = (
  path: string,
  truthValues: WarrantyClaim | null,
  truthBoxes: Readonly<Record<string, TruthBox>>,
  run: Comparison
): FieldComparison => {
  const truth = truthValues === null ? null : getFieldValue(truthValues, path)
  const compared = run.values === null ? undefined : getFieldValue(run.values, path)
  return {
    path,
    compared,
    valueMismatch: compared !== undefined && !sameValue(path, truth, compared),
    box: boxStatus(truthBoxes[path], run.boxes[path])
  }
}

/** Part-line paths a run extracted beyond the truth's part lines. */
export const extraPartPaths = (truthValues: WarrantyClaim | null, run: Comparison): ReadonlyArray<string> => {
  const have = truthValues?.parts.length ?? 0
  return (run.values?.parts ?? []).flatMap((line, i) =>
    i < have || (line.partNumber === null && line.description === null && line.amount === null)
      ? []
      : [`parts.${i}.partNumber`, `parts.${i}.description`, `parts.${i}.amount`]
  )
}
