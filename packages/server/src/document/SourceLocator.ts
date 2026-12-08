/**
 * SourceLocator: finds where each extracted claim value is printed on the
 * page, from the OCR words.
 *
 * - Text values (names, addresses, descriptions, brand, model) are matched
 *   with a fuzzy token-set F1 over windows of consecutive OCR words; long
 *   values may span several lines.
 * - Identifiers, e-mail, phone numbers, dates and amounts are matched per OCR
 *   line with a semi-global edit-distance alignment against their canonical
 *   printed forms (digit look-alikes mapped, separators dropped, dates in
 *   numeric and nl/fr/en month-name forms, amounts in Belgian and
 *   international notation). Matches may cover part of a word ("Nr:12345").
 * - Nearby label words ("Installatiedatum", "Date de la panne", …) adjust the
 *   ranking, and a greedy assignment avoids giving the same words to two
 *   fields with different values.
 *
 * Boxes are normalised coordinates on the page image the OCR ran on.
 */
import type { BBox, FieldSource, WarrantyClaim } from "@claim-intake/domain/WarrantyClaim"
import { fieldPaths, getFieldValue } from "@claim-intake/domain/WarrantyClaim"
import { Context, Effect, Layer } from "effect"
import { unionBox } from "./Geometry.ts"
import type { OcrDocument, OcrPage, OcrWord } from "./OcrDocument.ts"
import {
  alignAll,
  canonicalId,
  f1FromSims,
  f1UpperBound,
  foldText,
  lookalikeToDigit,
  MIN_TOKEN_SIM,
  ratio,
  stripDiacritics,
  textTokens,
  tokenSimilarity
} from "./TextMatch.ts"

export type FieldKind = "text" | "id" | "email" | "phone" | "date" | "amount" | "hours" | "none"

const scalarKinds: Record<string, FieldKind> = {
  submitterName: "text",
  submitterCompany: "text",
  submitterEmail: "email",
  submitterPhone: "phone",
  submitterLanguage: "none",
  siteAddress: "text",
  brand: "text",
  model: "text",
  serialNumber: "id",
  installDate: "date",
  failureDate: "date",
  errorCode: "id",
  faultDescription: "text",
  installerName: "text",
  installerVat: "id",
  labourHours: "hours",
  totalAmount: "amount",
  invoiceNumber: "id"
}

/** How a field's value is matched against the OCR text. */
export const fieldKind = (path: string): FieldKind => {
  const part = /^parts\.\d+\.(partNumber|description|amount)$/.exec(path)
  if (part) return part[1] === "partNumber" ? "id" : part[1] === "description" ? "text" : "amount"
  return scalarKinds[path] ?? "none"
}

/** Minimum match score per kind before a location is reported. */
export const DEFAULT_THRESHOLDS: Record<FieldKind, number> = {
  text: 0.7,
  id: 0.8,
  email: 0.85,
  phone: 0.8,
  date: 0.85,
  amount: 0.8,
  hours: 0.99,
  none: 1
}

export interface LocateOptions {
  readonly thresholds?: Partial<Record<FieldKind, number>>
}

/** One possible location of a value. */
export interface Candidate {
  readonly page: number
  /** Word indexes on the page. */
  readonly words: ReadonlyArray<number>
  readonly box: BBox
  readonly ocrConfidence: number
  /** Raw match score, 0..1. */
  readonly score: number
  /** Score used for ranking (label context, line crossings). */
  rank: number
}

// ---------------------------------------------------------------------------
// Label keywords (folded, nl/fr/en). A context token matches a keyword when
// equal, or when it starts with a keyword of 4+ characters.

const KEYWORDS: Record<string, ReadonlyArray<string>> = {
  submitterName: ["naam", "nom", "name", "aanvrager", "demandeur", "contactpersoon", "contact", "klant", "client", "customer"],
  submitterCompany: ["bedrijf", "firma", "societe", "entreprise", "company", "onderneming"],
  submitterEmail: ["mail", "email", "courriel", "e"],
  submitterPhone: ["tel", "telefoon", "telephone", "phone", "gsm", "mobile", "mobiel"],
  siteAddress: ["adres", "adresse", "address", "installatieadres", "locatie", "site", "lieu", "plaats"],
  brand: ["merk", "marque", "brand", "fabrikant"],
  model: ["model", "modele", "type"],
  serialNumber: ["serie", "serienummer", "serial", "sn", "numero"],
  installDate: ["installatie", "installation", "installe", "plaatsing", "geplaatst", "ingebruikname", "service", "mise", "installed"],
  failureDate: ["defect", "panne", "storing", "failure", "uitval", "breakdown", "fault", "incident", "probleem"],
  errorCode: ["foutcode", "fout", "code", "erreur", "error"],
  faultDescription: ["omschrijving", "beschrijving", "description", "probleem", "probleme", "symptomen", "symptomes"],
  installerName: ["installateur", "installer", "installeur", "vakman", "technicus"],
  installerVat: ["btw", "tva", "vat", "ondernemingsnummer", "kbo", "bce"],
  labourHours: ["arbeid", "arbeidsuren", "werkuren", "uren", "uur", "heures", "heure", "oeuvre", "labour", "labor", "hours", "werk"],
  totalAmount: ["totaal", "total", "totale", "bedrag", "montant", "amount", "som"],
  invoiceNumber: ["factuur", "factuurnummer", "facture", "invoice", "nr", "no", "numero"]
}

/** Keywords that point at a competing field (a penalty when seen next to a candidate). */
const COMPETING: Record<string, ReadonlyArray<string>> = {
  installDate: KEYWORDS.failureDate!,
  failureDate: [...KEYWORDS.installDate!, "factuur", "facture", "invoice"],
  totalAmount: ["subtotaal", "subtotal", "sous", "btw", "tva", "vat", "arbeid", "main"],
  submitterName: ["installateur", "installer", "installeur"],
  submitterCompany: ["installateur", "installer", "installeur"],
  installerName: ["aanvrager", "demandeur", "klant", "client"],
  invoiceNumber: ["serie", "serial", "btw", "tva", "vat"],
  serialNumber: ["factuur", "facture", "invoice", "btw", "tva", "vat"]
}

const HOUR_UNITS = new Set(["u", "uur", "uren", "h", "hr", "hrs", "hours", "hour", "heure", "heures"])

const keywordHit = (tokens: ReadonlyArray<string>, keywords: ReadonlyArray<string>) =>
  tokens.some((t) => keywords.some((k) => t === k || (k.length >= 4 && t.startsWith(k))))

// ---------------------------------------------------------------------------
// Page index

interface PageIndex {
  readonly page: OcrPage
  readonly tokens: ReadonlyArray<ReadonlyArray<string>>
}

const indexPage = (page: OcrPage): PageIndex => ({ page, tokens: page.words.map((w) => textTokens(w.text)) })

const meanConf = (words: ReadonlyArray<OcrWord>) =>
  words.length === 0 ? 0 : words.reduce((s, w) => s + w.confidence, 0) / words.length

/**
 * Tokens of label-like words near a box: to the left on the same row, and
 * just above it.
 */
const contextTokens = (idx: PageIndex, first: number, box: BBox): ReadonlyArray<string> => {
  const words = idx.page.words
  const start = words[first]!
  const h = Math.max(start.box.height, 0.005)
  const left: Array<{ i: number; d: number }> = []
  const above: Array<{ i: number; d: number }> = []
  words.forEach((w, i) => {
    if (i === first) return
    const overlap = Math.min(w.box.y + w.box.height, start.box.y + start.box.height) - Math.max(w.box.y, start.box.y)
    const sameRow = overlap >= 0.5 * Math.min(w.box.height, h)
    if (sameRow && w.box.x + w.box.width <= start.box.x + 0.002) {
      const gap = start.box.x - (w.box.x + w.box.width)
      if (gap <= 0.4) left.push({ i, d: gap })
      return
    }
    const dy = start.box.y - (w.box.y + w.box.height)
    if (dy >= -0.2 * h && dy <= 2.2 * h && w.box.x < box.x + box.width && w.box.x + w.box.width > box.x - 0.02) {
      above.push({ i, d: dy + Math.abs(w.box.x - box.x) })
    }
  })
  // A label sits right before the value, or just above it.
  left.sort((a, b) => a.d - b.d)
  above.sort((a, b) => a.d - b.d)
  return [...left.slice(0, 2), ...above.slice(0, 3)].flatMap(({ i }) => idx.tokens[i] ?? [])
}

const followingTokens = (idx: PageIndex, last: number): ReadonlyArray<string> => {
  const w = idx.page.words[last]
  const next = idx.page.words[last + 1]
  return w && next && next.lineIndex === w.lineIndex ? (idx.tokens[last + 1] ?? []) : []
}

// ---------------------------------------------------------------------------
// Text values: fuzzy token-set F1 over word windows

const textCandidates = (idx: PageIndex, value: string, threshold: number): Array<Candidate> => {
  const vTokens = textTokens(value)
  if (vTokens.length === 0) return []
  const words = idx.page.words
  // Best similarity of each word token to each value token.
  const sims = idx.tokens.map((ts) => ts.map((t) => vTokens.map((v) => tokenSimilarity(v, t))))
  // Words that can start or end a match: a fuzzy token match, or a fragment
  // that starts a value token (drop caps and split words: "A" "rdenne").
  const seed = sims.map(
    (rows, w) =>
      rows.some((r) => r.some((s) => s >= 0.6)) ||
      (idx.tokens[w] ?? []).some((t) => vTokens.some((v) => v.length > t.length && v.startsWith(t)))
  )
  const maxWords = Math.ceil(vTokens.length * 1.5) + 2
  const maxCrossings = vTokens.length >= 3 ? Math.max(1, Math.ceil(vTokens.length / 3)) : 0
  const joinedValue = vTokens.join("")
  const out: Array<Candidate> = []
  for (let i = 0; i < words.length; i++) {
    if (!seed[i]) continue
    let crossings = 0
    const winTokens: Array<string> = []
    const winSims: Array<ReadonlyArray<number>> = []
    for (let j = i; j < words.length && j - i < maxWords; j++) {
      if (j > i && words[j]!.lineIndex !== words[j - 1]!.lineIndex) {
        crossings++
        if (crossings > maxCrossings) break
      }
      winTokens.push(...idx.tokens[j]!)
      winSims.push(...sims[j]!)
      if (!seed[j]) continue
      let score = f1UpperBound(vTokens, winTokens, winSims)
      if (score >= threshold) score = f1FromSims(vTokens, winTokens, winSims)
      if (joinedValue.length <= 40 && j - i < 8) score = Math.max(score, ratio(joinedValue, winTokens.join("")))
      if (score < threshold) continue
      const ws = words.slice(i, j + 1)
      out.push({
        page: idx.page.page,
        words: ws.map((_, k) => i + k),
        box: unionBox(ws.map((w) => w.box)),
        ocrConfidence: meanConf(ws),
        score,
        rank: score - 0.01 * crossings
      })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Pattern values: per-line semi-global alignment of canonical forms

interface CanonChar {
  readonly c: string
  /** Word index on the page; -1 for the free gap between words. */
  readonly word: number
  /** Fraction range of the character within the word's text. */
  readonly f0: number
  readonly f1: number
  /** First character of an alphanumeric run in the original text. */
  readonly segStart: boolean
}

type PatternKind = "id" | "email" | "phone" | "date" | "amount" | "hours"

const isAlnum = (c: string) => /[\p{L}\p{N}]/u.test(c)
const isDigit = (c: string) => c >= "0" && c <= "9"

const numericish = (seg: string) => {
  const alnum = Array.from(seg).filter(isAlnum)
  const digits = alnum.filter(isDigit).length
  return digits > 0 && digits * 2 >= alnum.length
}

/** Canonical characters of one word (or value string) for a pattern kind. */
const canonWord = (text: string, kind: PatternKind, word: number): Array<CanonChar> => {
  const chars = Array.from(stripDiacritics(text))
  const L = chars.length
  const out: Array<CanonChar> = []
  const push = (c: string, i: number, segStart: boolean) => out.push({ c, word, f0: i / L, f1: (i + 1) / L, segStart })
  // Split into runs of characters the kind keeps.
  const keep = (c: string) =>
    kind === "email"
      ? /[\p{L}\p{N}@._+-]/u.test(c)
      : kind === "amount" || kind === "hours"
        ? isAlnum(c) || c === "," || c === "."
        : isAlnum(c) || (kind === "id" && c === "|")
  let i = 0
  while (i < L) {
    if (!keep(chars[i]!)) {
      i++
      continue
    }
    let j = i
    while (j < L && keep(chars[j]!)) j++
    const seg = chars.slice(i, j).join("")
    const mapped: Array<{ c: string; i: number }> = []
    for (let k = i; k < j; k++) {
      const ch = chars[k]!
      switch (kind) {
        case "id":
          mapped.push({ c: lookalikeToDigit(ch === "|" ? "I" : ch.toUpperCase()), i: k })
          break
        case "email":
          mapped.push({ c: ch.toLowerCase(), i: k })
          break
        case "phone":
          if (isDigit(ch)) mapped.push({ c: ch, i: k })
          else if (numericish(seg) && isDigit(lookalikeToDigit(ch))) mapped.push({ c: lookalikeToDigit(ch), i: k })
          break
        case "date":
          mapped.push({ c: numericish(seg) ? lookalikeToDigit(ch).toLowerCase() : ch.toLowerCase(), i: k })
          break
        case "amount":
        case "hours":
          if (ch === "," || ch === ".") mapped.push({ c: ".", i: k })
          else if (isDigit(ch)) mapped.push({ c: ch, i: k })
          else if (numericish(seg) && isDigit(lookalikeToDigit(ch))) mapped.push({ c: lookalikeToDigit(ch), i: k })
          break
      }
    }
    // Separators only count between digits.
    while (mapped[0]?.c === ".") mapped.shift()
    while (mapped[mapped.length - 1]?.c === ".") mapped.pop()
    mapped.forEach((m, n) => {
      push(m.c, m.i, n === 0)
    })
    i = j
  }
  return out
}

const canonString = (text: string, kind: PatternKind) =>
  canonWord(text, kind, 0)
    .map((c) => c.c)
    .join("")

interface CanonLine {
  readonly lineIndex: number
  readonly chars: ReadonlyArray<CanonChar>
  readonly text: string
}

const canonLines = (idx: PageIndex, kind: PatternKind): ReadonlyArray<CanonLine> =>
  idx.page.lines.map((line, lineIndex) => {
    const chars: Array<CanonChar> = []
    line.wordIndexes.forEach((wi, k) => {
      if (k > 0) chars.push({ c: " ", word: -1, f0: 0, f1: 0, segStart: false })
      chars.push(...canonWord(idx.page.words[wi]!.text, kind, wi))
    })
    return { lineIndex, chars, text: chars.map((c) => c.c).join("") }
  })

const MONTHS: ReadonlyArray<ReadonlyArray<string>> = [
  ["januari", "jan", "janvier", "janv", "january"],
  ["februari", "feb", "febr", "fevrier", "fevr", "fev", "february"],
  ["maart", "mrt", "mars", "march", "mar"],
  ["april", "apr", "avril", "avr"],
  ["mei", "mai", "may"],
  ["juni", "jun", "juin", "june"],
  ["juli", "jul", "juillet", "juil", "july"],
  ["augustus", "aug", "aout", "august"],
  ["september", "sep", "sept", "septembre"],
  ["oktober", "okt", "octobre", "oct", "october"],
  ["november", "nov", "novembre"],
  ["december", "dec", "decembre"]
]

/** Printed forms of an ISO date (numeric and month-name, nl/fr/en). */
export const dateVariants = (iso: string): ReadonlyArray<string> => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (!m) return [iso]
  const [y, mm, dd] = [m[1]!, m[2]!, m[3]!]
  const d = String(Number(dd))
  const mo = String(Number(mm))
  const yy = y.slice(2)
  const out = new Set<string>()
  for (const day of new Set([dd, d])) {
    for (const mon of new Set([mm, mo])) {
      out.add(`${day}/${mon}/${y}`)
      out.add(`${day}/${mon}/${yy}`)
    }
  }
  out.add(`${y}-${mm}-${dd}`)
  for (const name of MONTHS[Number(mm) - 1] ?? []) {
    out.add(`${d} ${name} ${y}`)
    out.add(`${dd} ${name} ${y}`)
    out.add(`${name} ${d} ${y}`)
    if (d === "1") out.add(`1er ${name} ${y}`)
    const suffix = d.endsWith("1") && d !== "11" ? "st" : d.endsWith("2") && d !== "12" ? "nd" : d.endsWith("3") && d !== "13" ? "rd" : "th"
    out.add(`${d}${suffix} ${name} ${y}`)
  }
  return [...out]
}

/** Printed forms of an amount: `1234,50`, `1.234,50`, `1,234.50`, `512`, `512,-`, … */
export const amountVariants = (value: number): ReadonlyArray<string> => {
  const cents = Math.round(Math.abs(value) * 100)
  const int = String(Math.floor(cents / 100))
  const frac = String(cents % 100).padStart(2, "0")
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  const out = new Set([`${int},${frac}`, `${grouped},${frac}`])
  if (frac.endsWith("0")) out.add(`${int},${frac[0]}`)
  if (frac === "00") {
    out.add(int)
    out.add(grouped)
  }
  return [...out]
}

/** Printed forms of a number of hours: `3,5`, `3.50`, `4`, … */
export const hoursVariants = (value: number): ReadonlyArray<string> => {
  const out = new Set(amountVariants(value))
  const cents = Math.round(Math.abs(value) * 100)
  if (cents % 100 === 0) out.add(`${cents / 100},0`)
  return [...out]
}

/** Printed forms of a phone number: as given, national (0…) and international (32…). */
export const phoneVariants = (value: string): ReadonlyArray<string> => {
  const digits = value.replace(/\D/g, "")
  const out = new Set([digits])
  const intl = digits.startsWith("00") ? digits.slice(2) : value.trim().startsWith("+") ? digits : null
  if (intl?.startsWith("32")) {
    out.add(`0${intl.slice(2)}`)
    out.add(intl)
  }
  if (digits.startsWith("0") && !digits.startsWith("00")) out.add(`32${digits.slice(1)}`)
  return [...out]
}

const patternVariants = (kind: PatternKind, value: string | number): ReadonlyArray<string> => {
  switch (kind) {
    case "date":
      return dateVariants(String(value))
    case "amount":
      return typeof value === "number" ? amountVariants(value) : [value]
    case "hours":
      return typeof value === "number" ? hoursVariants(value) : [value]
    case "phone":
      return phoneVariants(String(value))
    default:
      return [String(value)]
  }
}

const charsBox = (idx: PageIndex, chars: ReadonlyArray<CanonChar>, wordCanonLength: (w: number) => number) => {
  const byWord = new Map<number, { f0: number; f1: number; n: number }>()
  for (const c of chars) {
    if (c.word < 0) continue
    const cur = byWord.get(c.word)
    byWord.set(c.word, cur ? { f0: Math.min(cur.f0, c.f0), f1: Math.max(cur.f1, c.f1), n: cur.n + 1 } : { f0: c.f0, f1: c.f1, n: 1 })
  }
  const boxes = [...byWord.entries()].map(([w, r]) => {
    const b = idx.page.words[w]!.box
    // The whole word matched: use its box rather than a character estimate.
    if (r.n >= wordCanonLength(w)) return b
    return { x: b.x + b.width * r.f0, y: b.y, width: b.width * (r.f1 - r.f0), height: b.height }
  })
  return { words: [...byWord.keys()], box: unionBox(boxes) }
}

const patternCandidates = (
  idx: PageIndex,
  lines: ReadonlyArray<CanonLine>,
  kind: PatternKind,
  value: string | number,
  threshold: number
): Array<Candidate> => {
  const patterns = [...new Set(patternVariants(kind, value).map((v) => canonString(v, kind)))].filter((p) => p !== "")
  // A match covering every letter and digit of a word gets the word's box;
  // otherwise the box is cut to the matched characters ("4h" → "4").
  const wordCanonLength = (w: number) => Array.from(idx.page.words[w]!.text).filter(isAlnum).length
  const out: Array<Candidate> = []
  for (const line of lines) {
    if (line.text.trim() === "") continue
    const best = new Map<string, Candidate>()
    for (const p of patterns) {
      const maxDistance = Math.floor(p.length * (1 - threshold) + 1e-9)
      const free = (j: number) => line.chars[j]!.word < 0
      for (const a of alignAll(p, line.text, maxDistance, free)) {
        const startOk = line.chars[a.start]!.segStart
        const next = line.chars[a.end]
        const endOk = next === undefined || next.segStart || next.word < 0
        let score = 1 - a.distance / p.length
        if (!startOk || !endOk) {
          if (p.length <= 5) continue
          score -= 0.1
        }
        if (score < threshold) continue
        const { words, box } = charsBox(idx, line.chars.slice(a.start, a.end), wordCanonLength)
        const key = `${a.start}:${a.end}`
        const prev = best.get(key)
        if (prev && prev.score >= score) continue
        best.set(key, {
          page: idx.page.page,
          words,
          box,
          ocrConfidence: meanConf(words.map((w) => idx.page.words[w]!)),
          score,
          rank: score
        })
      }
    }
    out.push(...best.values())
  }
  return out
}

// ---------------------------------------------------------------------------
// Candidates per field

const overlaps = (a: Candidate, b: Candidate) => a.page === b.page && a.words.some((w) => b.words.includes(w))

/** Keep the best of overlapping candidates (by rank), at most `max`. */
const suppress = (cands: ReadonlyArray<Candidate>, max: number): Array<Candidate> => {
  const sorted = [...cands].sort((a, b) => b.rank - a.rank || a.words.length - b.words.length)
  const kept: Array<Candidate> = []
  for (const c of sorted) {
    if (kept.length >= max) break
    if (kept.every((k) => !overlaps(k, c))) kept.push(c)
  }
  return kept
}

const CONTEXT_BONUS = 0.08

/** Adjust a candidate's rank by nearby labels; returns false when it should be dropped. */
const applyContext = (field: string, kind: FieldKind, idx: PageIndex, c: Candidate): boolean => {
  const keyField = /^parts\./.test(field) ? null : field
  if (!keyField) return true
  const first = Math.min(...c.words)
  const last = Math.max(...c.words)
  const ctx = contextTokens(idx, first, c.box)
  const positive = KEYWORDS[keyField] ?? []
  const negative = COMPETING[keyField] ?? []
  let bonus = 0
  if (keywordHit(ctx, positive)) bonus += CONTEXT_BONUS
  if (keywordHit(ctx, negative)) bonus -= CONTEXT_BONUS
  if (kind === "hours") {
    const unit =
      followingTokens(idx, last).some((t) => HOUR_UNITS.has(t)) ||
      /\d\s*(u|h|uur|uren|hrs?|hours?|heures?)\.?$/i.test(idx.page.words[last]?.text ?? "")
    // A bare small number is only a labour-hours value next to a label or unit.
    if (unit) bonus += CONTEXT_BONUS
    if (bonus <= 0) return false
  }
  c.rank += bonus
  return true
}

/** All plausible locations of one value, best first. */
export const findCandidates = (
  doc: OcrDocument,
  field: string,
  value: string | number,
  options?: LocateOptions,
  cache?: Map<string, ReadonlyArray<CanonLine>>
): Array<Candidate> => {
  const kind = fieldKind(field)
  if (kind === "none") return []
  const threshold = options?.thresholds?.[kind] ?? DEFAULT_THRESHOLDS[kind]
  const out: Array<Candidate> = []
  for (const page of doc.pages) {
    const idx = indexPage(page)
    let cands: Array<Candidate>
    if (kind === "text") {
      const vTokens = textTokens(String(value))
      const t = vTokens.length >= 4 ? Math.min(threshold, 0.65) : threshold
      cands = textCandidates(idx, String(value), t)
    } else {
      const key = `${page.page}:${kind}`
      let lines = cache?.get(key)
      if (!lines) {
        lines = canonLines(idx, kind)
        cache?.set(key, lines)
      }
      cands = patternCandidates(idx, lines, kind, value, threshold)
    }
    out.push(...suppress(cands, 12).filter((c) => applyContext(field, kind, idx, c)))
  }
  // Equal ranks: the first occurrence in reading order (letterhead before signature).
  return out.sort((a, b) => b.rank - a.rank || a.page - b.page || Math.min(...a.words) - Math.min(...b.words))
}

const CURRENCY = /^(€|eur|euro)$/i

/**
 * The reported box: the matched characters, stretched vertically to the
 * height of their OCR lines (so short words without ascenders or descenders
 * get a full text-line box), plus an adjacent currency sign for amounts.
 */
const finalBox = (doc: OcrDocument, path: string, c: Candidate): BBox => {
  const page = doc.pages.find((p) => p.page === c.page)
  if (!page) return c.box
  const boxes: Array<BBox> = [c.box]
  if (fieldKind(path) === "amount") {
    const first = Math.min(...c.words)
    const last = Math.max(...c.words)
    for (const i of [first - 1, last + 1]) {
      const w = page.words[i]
      const anchor = page.words[i < first ? first : last]
      if (w && anchor && w.lineIndex === anchor.lineIndex && CURRENCY.test(w.text)) boxes.push(w.box)
    }
  }
  const box = unionBox(boxes)
  if (doc.method !== "tesseract") return box
  // Tesseract boxes hug the ink; a PDF text layer (and the UI highlight)
  // uses the font's line box. Grow each matched line to ~1.3× the tallest
  // word on that OCR line, around the matched words.
  let top = box.y
  let bottom = box.y + box.height
  const byLine = new Map<number, Array<OcrWord>>()
  for (const w of c.words) {
    const word = page.words[w]
    if (word) byLine.set(word.lineIndex, [...(byLine.get(word.lineIndex) ?? []), word])
  }
  for (const [lineIndex, ws] of byLine) {
    const line = page.lines[lineIndex]
    if (!line) continue
    // Ignore rules and borders OCR'd as "|" and outliers when sizing the line.
    const heights = line.wordIndexes
      .map((i) => page.words[i])
      .filter((w) => w !== undefined && /[\p{L}\p{N}]/u.test(w.text))
      .map((w) => w!.box.height)
      .sort((a, b) => a - b)
    const median = heights[Math.floor(heights.length / 2)] ?? 0
    const tallest = Math.min(Math.max(0, ...heights), 1.6 * median)
    const y0 = Math.min(...ws.map((w) => w.box.y))
    const y1 = Math.max(...ws.map((w) => w.box.y + w.box.height))
    const target = Math.max(1.3 * tallest, y1 - y0)
    const centre = (y0 + y1) / 2
    top = Math.min(top, centre - target / 2)
    bottom = Math.max(bottom, centre + target / 2)
  }
  return { x: box.x, y: Math.max(0, top), width: box.width, height: Math.min(1, bottom) - Math.max(0, top) }
}

const toSource = (doc: OcrDocument, path: string, c: Candidate): FieldSource => ({
  page: c.page,
  box: finalBox(doc, path, c),
  ocrConfidence: c.ocrConfidence,
  matchScore: Math.min(1, Math.max(0, c.score))
})

const normalisedValue = (path: string, value: string | number) => {
  const kind = fieldKind(path)
  return `${kind}:${kind === "text" ? foldText(String(value)) : canonicalId(String(value))}`
}

const nested = (a: string | number, b: string | number) => {
  const fa = ` ${foldText(String(a))} `
  const fb = ` ${foldText(String(b))} `
  return fa.length !== fb.length && (fa.includes(fb) || fb.includes(fa))
}

/** Field paths located after the others, so they can use the part-row anchors. */
const isDependent = (path: string) =>
  /^parts\.\d+\.(description|amount)$/.test(path) || path === "totalAmount" || path === "labourHours"

const ROW_BONUS = 0.1

const sameRow = (a: BBox, b: BBox) => {
  const overlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return overlap >= 0.4 * Math.min(a.height, b.height)
}

/**
 * Locate every field of an extracted claim on the OCR pages. Returns a source
 * (or `null` when not found / no value) for every field path of the claim.
 */
export const locateFields = (
  doc: OcrDocument,
  claim: WarrantyClaim,
  options?: LocateOptions
): Record<string, FieldSource | null> => {
  const paths = fieldPaths(claim)
  const result: Record<string, FieldSource | null> = {}
  const cache = new Map<string, ReadonlyArray<CanonLine>>()
  const candidates = new Map<string, Array<Candidate>>()
  for (const path of paths) {
    result[path] = null
    const value = getFieldValue(claim, path)
    if (value === null || value === "") continue
    const cands = findCandidates(doc, path, value, options, cache)
    if (cands.length > 0) candidates.set(path, cands)
  }

  const assigned = new Map<string, Candidate>()
  // Greedy, best rank first. Words go to one field only, unless the values
  // are equal (one printed value can fill two fields, e.g. the submitting
  // company is the installer) or one value is printed inside the other (the
  // error code inside the description).
  const assign = (group: ReadonlyArray<string>) => {
    const pairs = group
      .flatMap((p) => (candidates.get(p) ?? []).map((c) => ({ p, c })))
      .sort((a, b) => b.c.rank - a.c.rank)
    for (const { p, c } of pairs) {
      if (assigned.has(p)) continue
      const vp = getFieldValue(claim, p)
      const clash = [...assigned.entries()].some(([q, other]) => {
        if (!overlaps(other, c)) return false
        const vq = getFieldValue(claim, q)
        if (vp === null || vq === null) return true
        return !nested(vp, vq) && normalisedValue(p, vp) !== normalisedValue(q, vq)
      })
      if (!clash) assigned.set(p, c)
    }
  }

  const located = [...candidates.keys()]
  assign(located.filter((p) => !isDependent(p)))

  // Part descriptions and amounts sit on the row of their part number; the
  // total doesn't.
  const partRows = new Map<number, Candidate>()
  for (const [p, c] of assigned) {
    const m = /^parts\.(\d+)\.partNumber$/.exec(p)
    if (m) partRows.set(Number(m[1]), c)
  }
  for (const p of located.filter(isDependent)) {
    const m = /^parts\.(\d+)\.(description|amount)$/.exec(p)
    for (const c of candidates.get(p) ?? []) {
      if (m) {
        const anchor = partRows.get(Number(m[1]))
        if (anchor && anchor.page === c.page && sameRow(anchor.box, c.box)) c.rank += ROW_BONUS
      } else if (p === "totalAmount" || p === "labourHours") {
        if ([...partRows.values()].some((a) => a.page === c.page && sameRow(a.box, c.box))) c.rank -= ROW_BONUS
      }
    }
  }
  assign(located.filter(isDependent))

  for (const [p, c] of assigned) result[p] = toSource(doc, p, c)
  return result
}

// ---------------------------------------------------------------------------
// Service

export class SourceLocator extends Context.Service<
  SourceLocator,
  {
    /** Evidence location for every field path of the claim (`null` when not found). */
    locate(doc: OcrDocument, claim: WarrantyClaim): Effect.Effect<Record<string, FieldSource | null>>
  }
>()("@claim-intake/server/document/SourceLocator") {
  static readonly layer = Layer.succeed(
    SourceLocator,
    SourceLocator.of({
      locate: (doc, claim) => Effect.sync(() => locateFields(doc, claim))
    })
  )

  static readonly layerWith = (options: LocateOptions) =>
    Layer.succeed(
      SourceLocator,
      SourceLocator.of({
        locate: (doc, claim) => Effect.sync(() => locateFields(doc, claim, options))
      })
    )
}

export { MIN_TOKEN_SIM }
