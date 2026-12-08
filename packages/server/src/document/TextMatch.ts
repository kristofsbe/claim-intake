/**
 * Pure string normalisation and fuzzy-matching primitives used by the
 * SourceLocator.
 */

/** Strip diacritics and fold ligatures; keeps case. */
export const stripDiacritics = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/ß/g, "ss")
    .replace(/[œŒ]/g, (c) => (c === "œ" ? "oe" : "OE"))
    .replace(/[æÆ]/g, (c) => (c === "æ" ? "ae" : "AE"))

/** Lowercase, no diacritics, punctuation to spaces, collapsed whitespace. */
export const foldText = (s: string): string =>
  stripDiacritics(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

export const textTokens = (s: string): Array<string> => {
  const f = foldText(s)
  return f === "" ? [] : f.split(" ")
}

const LOOKALIKE_DIGITS: Record<string, string> = {
  O: "0",
  o: "0",
  Q: "0",
  I: "1",
  l: "1",
  L: "1",
  i: "1",
  "|": "1",
  S: "5",
  s: "5",
  B: "8"
}

/** Map letters that OCR confuses with digits to those digits. */
export const lookalikeToDigit = (ch: string): string => LOOKALIKE_DIGITS[ch] ?? ch

/** Canonical form for identifiers: uppercase alphanumerics with digit look-alikes mapped. */
export const canonicalId = (s: string): string =>
  Array.from(stripDiacritics(s).replace(/\|/g, "1"))
    .filter((c) => /[\p{L}\p{N}]/u.test(c))
    .map((c) => lookalikeToDigit(c.toUpperCase()))
    .join("")

export const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  let cur = new Array<number>(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    const ca = a.charCodeAt(i - 1)
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost)
    }
    ;[prev, cur] = [cur, prev]
  }
  return prev[b.length]!
}

/** 1 - normalised edit distance (1 = identical). */
export const ratio = (a: string, b: string): number => {
  const max = Math.max(a.length, b.length)
  return max === 0 ? 1 : 1 - levenshtein(a, b) / max
}

const hasDigit = (s: string) => /\d/.test(s)

/**
 * Similarity of two folded tokens: exact for very short tokens, edit-distance
 * ratio otherwise; tokens with digits are compared after look-alike mapping.
 */
export const tokenSimilarity = (a: string, b: string): number => {
  if (a === b) return 1
  if (hasDigit(a) || hasDigit(b)) {
    const ca = canonicalId(a)
    const cb = canonicalId(b)
    if (ca === cb) return 0.95
    if (Math.min(ca.length, cb.length) <= 3) return 0
    return ratio(ca, cb)
  }
  if (Math.min(a.length, b.length) <= 2) return 0
  return ratio(a, b)
}

/**
 * Fuzzy token-set F1 between value tokens and window tokens, weighted by
 * token length: recall = how much of the value is covered, precision = how
 * much of the window belongs to the value.
 */
export const tokenSetF1 = (value: ReadonlyArray<string>, window: ReadonlyArray<string>): number => {
  if (value.length === 0 || window.length === 0) return 0
  const sims = window.map((w) => value.map((v) => tokenSimilarity(v, w)))
  return f1FromSims(value, window, sims)
}

const f1 = (rNum: number, rDen: number, pNum: number, pDen: number) => {
  const r = rDen === 0 ? 0 : rNum / rDen
  const p = pDen === 0 ? 0 : pNum / pDen
  return r + p === 0 ? 0 : (2 * p * r) / (p + r)
}

/**
 * Token-set F1 from a window-token × value-token similarity matrix, with a
 * greedy one-to-one matching of tokens (best pairs first), weighted by token
 * length.
 */
export const f1FromSims = (
  value: ReadonlyArray<string>,
  window: ReadonlyArray<string>,
  sims: ReadonlyArray<ReadonlyArray<number>>
): number => {
  const pairs: Array<{ w: number; v: number; s: number }> = []
  sims.forEach((row, w) => {
    row.forEach((s, v) => {
      if (s >= MIN_TOKEN_SIM) pairs.push({ w, v, s })
    })
  })
  pairs.sort((a, b) => b.s - a.s)
  const usedW = new Set<number>()
  const usedV = new Set<number>()
  let rNum = 0
  let pNum = 0
  for (const { w, v, s } of pairs) {
    if (usedW.has(w) || usedV.has(v)) continue
    usedW.add(w)
    usedV.add(v)
    rNum += value[v]!.length * s
    pNum += window[w]!.length * s
  }
  const rDen = value.reduce((n, t) => n + t.length, 0)
  const pDen = window.reduce((n, t) => n + t.length, 0)
  return f1(rNum, rDen, pNum, pDen)
}

export const MIN_TOKEN_SIM = 0.5

/**
 * Upper bound of `f1FromSims` that lets several window tokens match the same
 * value token (cheap pre-filter).
 */
export const f1UpperBound = (
  value: ReadonlyArray<string>,
  window: ReadonlyArray<string>,
  sims: ReadonlyArray<ReadonlyArray<number>>
): number => {
  let recallNum = 0
  let recallDen = 0
  value.forEach((v, vi) => {
    let best = 0
    for (const row of sims) best = Math.max(best, row[vi] ?? 0)
    recallNum += v.length * (best >= MIN_TOKEN_SIM ? best : 0)
    recallDen += v.length
  })
  let precNum = 0
  let precDen = 0
  window.forEach((w, wi) => {
    const best = Math.max(0, ...(sims[wi] ?? []))
    precNum += w.length * (best >= MIN_TOKEN_SIM ? best : 0)
    precDen += w.length
  })
  return f1(recallNum, recallDen, precNum, precDen)
}

export interface Alignment {
  /** Edit distance between the pattern and `text[start..end)`. */
  readonly distance: number
  readonly start: number
  readonly end: number
}

/**
 * Semi-global alignment: the best matches of `pattern` against any substring
 * of `text`. Characters of `text` for which `free(j)` is true (word gaps) can
 * be skipped at no cost. Returns non-overlapping matches with distance ≤
 * `maxDistance`, best first.
 */
export const alignAll = (
  pattern: string,
  text: string,
  maxDistance: number,
  free: (j: number) => boolean = () => false
): Array<Alignment> => {
  const m = pattern.length
  const n = text.length
  if (m === 0 || n === 0) return []
  // D[i][j]: cost of aligning pattern[0..i) ending at text position j.
  let prevD = new Array<number>(n + 1).fill(0)
  let prevS = Array.from({ length: n + 1 }, (_, j) => j)
  let curD = new Array<number>(n + 1)
  let curS = new Array<number>(n + 1)
  for (let i = 1; i <= m; i++) {
    curD[0] = i
    curS[0] = 0
    const pc = pattern.charCodeAt(i - 1)
    for (let j = 1; j <= n; j++) {
      const sub = prevD[j - 1]! + (pc === text.charCodeAt(j - 1) ? 0 : 1)
      const del = prevD[j]! + 1
      const ins = curD[j - 1]! + (free(j - 1) ? 0 : 1)
      if (sub <= del && sub <= ins) {
        curD[j] = sub
        curS[j] = prevS[j - 1]!
      } else if (ins <= del) {
        curD[j] = ins
        curS[j] = curS[j - 1]!
      } else {
        curD[j] = del
        curS[j] = prevS[j]!
      }
    }
    ;[prevD, curD] = [curD, prevD]
    ;[prevS, curS] = [curS, prevS]
  }
  const found: Array<Alignment> = []
  for (let j = 1; j <= n; j++) {
    const d = prevD[j]!
    if (d > maxDistance) continue
    // Keep the end of a run of equal-or-better positions only.
    if (j < n && prevD[j + 1]! < d) continue
    if (j < n && prevD[j + 1]! === d && prevS[j + 1]! === prevS[j]!) continue
    let start = prevS[j]!
    let end = j
    while (start < end && free(start)) start++
    while (end > start && free(end - 1)) end--
    if (end > start) found.push({ distance: d, start, end })
  }
  found.sort((a, b) => a.distance - b.distance || a.end - a.start - (b.end - b.start))
  const kept: Array<Alignment> = []
  for (const a of found) {
    if (kept.every((k) => a.end <= k.start || a.start >= k.end)) kept.push(a)
  }
  return kept
}
