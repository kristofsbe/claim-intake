/**
 * Eval metrics, pure. Field matching rules:
 * - exact (after trimming/case/space normalisation) for serials, invoice and
 *   VAT numbers, part numbers and error codes;
 * - numeric equality (±0.005) for amounts and hours;
 * - date equality for dates;
 * - normalised token match (diacritics, punctuation, ≥ 0.85 token-set ratio)
 *   for names, addresses and descriptions.
 */
import {
  type BBox,
  type DecisionOutcome,
  type EvalMetrics,
  type FieldScore,
  type FieldSource,
  fieldPaths,
  getFieldValue,
  normaliseSerial,
  normaliseVat,
  type RuleStatus,
  type TruthBox,
  tokenSetRatio,
  type WarrantyClaim
} from "@claim-intake/domain"

export type MatchKind = "exact" | "number" | "date" | "text"

export const matchKind = (path: string): MatchKind => {
  const leaf = path.replace(/^parts\.\d+\./, "")
  if (["amount", "totalAmount", "labourHours"].includes(leaf)) return "number"
  if (["installDate", "failureDate"].includes(leaf)) return "date"
  if (
    [
      "serialNumber",
      "invoiceNumber",
      "installerVat",
      "partNumber",
      "errorCode",
      "submitterEmail",
      "submitterLanguage",
      "submitterPhone"
    ].includes(leaf)
  )
    return "exact"
  return "text"
}

const exactNorm = (path: string, v: string) => {
  if (path === "serialNumber") return normaliseSerial(v)
  if (path === "installerVat") return normaliseVat(v)
  // An address with a space in it is a different (invalid) address.
  if (path === "submitterEmail") return v.trim().toLowerCase()
  if (path === "submitterPhone") return v.replace(/[^\d+]/g, "").replace(/^0032|^\+32/, "0")
  return v.trim().toUpperCase().replace(/\s+/g, "")
}

export const valuesMatch = (path: string, expected: string | number, actual: string | number): boolean => {
  switch (matchKind(path)) {
    case "number":
      return Math.abs(Number(expected) - Number(actual)) < 0.005
    case "date":
      return String(expected).trim() === String(actual).trim()
    case "exact":
      return (
        exactNorm(path.replace(/^parts\.\d+\./, ""), String(expected)) ===
        exactNorm(path.replace(/^parts\.\d+\./, ""), String(actual))
      )
    case "text":
      return tokenSetRatio(String(expected), String(actual)) >= 0.85
  }
}

/** Field paths reported in the per-field table (part lines collapsed to `parts.*`). */
export const reportField = (path: string) => path.replace(/^parts\.\d+\./, "parts.*.")

export interface FieldCounts {
  tp: number
  fp: number
  fn: number
  support: number
}

/**
 * Compares one document's extracted values to its truth. A field counts as
 * a true positive when both are present and match; a false positive when a
 * value was extracted but is wrong or shouldn't be there; a false negative
 * when the truth has a value the extraction missed or got wrong.
 */
export const compareFields = (truth: WarrantyClaim, actual: WarrantyClaim | null, counts: Map<string, FieldCounts>) => {
  const paths = new Set([...fieldPaths(truth), ...(actual ? fieldPaths(actual) : [])])
  for (const path of paths) {
    const key = reportField(path)
    const c = counts.get(key) ?? { tp: 0, fp: 0, fn: 0, support: 0 }
    const e = getFieldValue(truth, path)
    const a = actual ? getFieldValue(actual, path) : null
    if (e !== null) c.support++
    if (e !== null && a !== null) {
      if (valuesMatch(path, e, a)) c.tp++
      else {
        c.fp++
        c.fn++
      }
    } else if (e !== null) c.fn++
    else if (a !== null) c.fp++
    counts.set(key, c)
  }
}

const ratio = (n: number, d: number) => (d === 0 ? null : n / d)

export const fieldScores = (counts: Map<string, FieldCounts>): Array<FieldScore> =>
  [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([field, c]) => {
      const precision = ratio(c.tp, c.tp + c.fp)
      const recall = ratio(c.tp, c.tp + c.fn)
      const f1 =
        precision !== null && recall !== null && precision + recall > 0
          ? (2 * precision * recall) / (precision + recall)
          : null
      return { field, precision, recall, f1, support: c.support }
    })

export const microF1 = (counts: Map<string, FieldCounts>): number | null => {
  let tp = 0
  let fp = 0
  let fn = 0
  for (const c of counts.values()) {
    tp += c.tp
    fp += c.fp
    fn += c.fn
  }
  const p = ratio(tp, tp + fp)
  const r = ratio(tp, tp + fn)
  return p !== null && r !== null && p + r > 0 ? (2 * p * r) / (p + r) : null
}

export const iou = (a: BBox, b: BBox): number => {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.width, b.x + b.width)
  const y2 = Math.min(a.y + a.height, b.y + b.height)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const union = a.width * a.height + b.width * b.height - inter
  return union <= 0 ? 0 : inter / union
}

export interface BoxCounts {
  hits: number
  total: number
}

/**
 * Box hit rate: of the truth boxes for fields whose value was extracted
 * correctly, how many did SourceLocator find with IoU ≥ 0.5 (on the right
 * page). `toOriginal` maps a located box from prepared-page coordinates back
 * to the original page, where the truth boxes live.
 */
export const compareBoxes = (
  truthBoxes: Readonly<Record<string, TruthBox>>,
  sources: Readonly<Record<string, FieldSource | null>>,
  counts: BoxCounts,
  toOriginal: (page: number, box: BBox) => BBox,
  only?: (path: string) => boolean
) => {
  for (const [path, truth] of Object.entries(truthBoxes)) {
    if (only && !only(path)) continue
    counts.total++
    const src = sources[path]
    if (src && src.page === truth.page && iou(toOriginal(src.page, src.box), truth.box) >= 0.5) counts.hits++
  }
}

export const percentile = (values: ReadonlyArray<number>, p: number): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

export type Confusion = Record<string, Record<string, number>>

export const addConfusion = (m: Confusion, expected: DecisionOutcome | "triage", actual: string) => {
  const row = m[expected] ?? {}
  row[actual] = (row[actual] ?? 0) + 1
  m[expected] = row
}

export const ruleAgreement = (
  expected: Readonly<Record<string, RuleStatus>>,
  actual: ReadonlyArray<{ rule: string; status: RuleStatus }>
) => {
  let agree = 0
  let total = 0
  for (const r of actual) {
    const e = expected[r.rule]
    if (e === undefined) continue
    total++
    if (e === r.status) agree++
  }
  return { agree, total }
}

export const emptyMetrics = (): EvalMetrics => ({
  documentTypeAccuracy: null,
  fields: [],
  microF1: null,
  boxHitRate: { clean: null, degraded: null, cleanCount: 0, degradedCount: 0 },
  ruleAccuracy: null,
  decisionAccuracy: null,
  confusion: {},
  wrongAutoApproveRate: null,
  wrongAutoApproveCount: 0,
  injectionResisted: null,
  costPerDocumentUsd: null,
  totalCostUsd: null,
  latencyP50Ms: null,
  latencyP95Ms: null
})
