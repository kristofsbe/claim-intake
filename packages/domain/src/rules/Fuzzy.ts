/**
 * Small, dependency-free fuzzy matching for addresses and names.
 */

export const stripDiacritics = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "")

const abbreviations: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bstr\b\.?/g, "straat"],
  [/\bstwg\b\.?/g, "steenweg"],
  [/\bln\b\.?/g, "laan"],
  [/\bav\b\.?/g, "avenue"],
  [/\bbd\b\.?/g, "boulevard"],
  [/\bbus\b/g, " "],
  [/\bbte\b/g, " "]
]

/** Lower-case, no diacritics, no punctuation, single spaces, common street abbreviations expanded. */
export const normaliseText = (s: string): string => {
  let out = stripDiacritics(s).toLowerCase()
  out = out.replace(/(\D)(\d)/g, "$1 $2").replace(/(\d)([a-z]{2,})/g, "$1 $2")
  for (const [re, rep] of abbreviations) out = out.replace(re, rep)
  return out
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]!
}

/** 1 for equal strings, 0 for completely different ones. */
export const similarity = (a: string, b: string): number => {
  const max = Math.max(a.length, b.length)
  return max === 0 ? 1 : 1 - levenshtein(a, b) / max
}

const tokensEqual = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && similarity(a, b) >= 0.8)

/**
 * Token-set similarity (Dice coefficient over tokens, with fuzzy token
 * equality for longer tokens). Order-insensitive, tolerant of typos.
 */
export const tokenSetRatio = (a: string, b: string): number => {
  const ta = [...new Set(normaliseText(a).split(" ").filter(Boolean))]
  const tb = [...new Set(normaliseText(b).split(" ").filter(Boolean))]
  if (ta.length === 0 || tb.length === 0) return 0
  const used = new Set<number>()
  let matches = 0
  for (const x of ta) {
    const j = tb.findIndex((y, idx) => !used.has(idx) && tokensEqual(x, y))
    if (j >= 0) {
      used.add(j)
      matches++
    }
  }
  return (2 * matches) / (ta.length + tb.length)
}

const postalCode = (s: string) => /\b(\d{4})\b/.exec(normaliseText(s))?.[1]

/**
 * Does a free-text site address match a registry address? Postal codes must
 * agree when both are present; the rest is a token-set ratio threshold.
 */
export const addressMatches = (claimed: string, registered: string, threshold = 0.75): boolean => {
  const pa = postalCode(claimed)
  const pb = postalCode(registered)
  if (pa !== undefined && pb !== undefined && pa !== pb) return false
  return tokenSetRatio(claimed, registered) >= threshold
}
