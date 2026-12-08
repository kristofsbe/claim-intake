/**
 * Serial number check characters, as documented in data/brands.json.
 */
import type { Brand, BrandId, CheckRule } from "../Catalog.ts"

const LETTERS23 = "ABCDEFGHJKLMNPRSTUVWXYZ"

/** Noordwind: weights 10..2 over 9 digits, C = (11 - S mod 11) mod 11, 10 → X. */
export const mod11Check = (digits: string): string => {
  let sum = 0
  for (let i = 0; i < digits.length; i++) sum += Number(digits[i]) * (digits.length + 1 - i)
  const c = (11 - (sum % 11)) % 11
  return c === 10 ? "X" : String(c)
}

/** Ardenne Thermique: S = Σ digit × position (1-based), letter at S mod 23 of A–Z without I, O, Q. */
export const letter23Check = (digits: string): string => {
  let sum = 0
  for (let i = 0; i < digits.length; i++) sum += Number(digits[i]) * (i + 1)
  return LETTERS23[sum % 23]!
}

/** Polderlucht: standard Luhn check digit over the payload digits. */
export const luhnCheck = (digits: string): string => {
  let sum = 0
  let double = true
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i])
    if (double) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    double = !double
  }
  return String((10 - (sum % 10)) % 10)
}

const checkFns: Record<CheckRule, (digits: string) => string> = {
  mod11: mod11Check,
  weighted_letter23: letter23Check,
  luhn: luhnCheck
}

/** Upper-cases, trims and unifies dashes and spaces so "nw 2114 00387 6" style input compares. */
export const normaliseSerial = (raw: string): string =>
  raw
    .trim()
    .toUpperCase()
    .replace(/[‐-―−]/g, "-")
    .replace(/\s*-\s*/g, "-")
    .replace(/\s+/g, "-")

/** Maps letters that OCR and people confuse with digits in the numeric groups. */
export const fixDigitLookalikes = (serial: string): string => {
  const lookalikes: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", S: "5", B: "8", Z: "2" }
  return normaliseSerial(serial)
    .split("-")
    .map((segment, i) => {
      if (i === 0) return segment
      const digits = segment.replace(/[^0-9]/g, "").length
      // Only mostly-numeric groups are corrected, so plant codes like "LG" stay.
      return digits * 2 >= segment.length ? segment.replace(/[OQDILSBZ]/g, (c) => lookalikes[c] ?? c) : segment
    })
    .join("-")
}

export type SerialCheck =
  | { readonly _tag: "Valid"; readonly normalised: string }
  | { readonly _tag: "BadFormat"; readonly normalised: string }
  | { readonly _tag: "BadCheck"; readonly normalised: string; readonly expected: string }

export const checkSerial = (brand: Brand, raw: string): SerialCheck => {
  const normalised = normaliseSerial(raw)
  const m = new RegExp(brand.serial.regex).exec(normalised)
  if (!m) return { _tag: "BadFormat", normalised }
  const groups = m.slice(1)
  const check = groups[groups.length - 1]!
  const digits = groups
    .slice(0, -1)
    .join("")
    .replace(/[^0-9]/g, "")
  const expected = checkFns[brand.serial.check_rule](digits)
  return check === expected ? { _tag: "Valid", normalised } : { _tag: "BadCheck", normalised, expected }
}

export const brandFromSerialPrefix = (raw: string): BrandId | undefined => {
  const s = normaliseSerial(raw)
  if (s.startsWith("NW-")) return "noordwind"
  if (s.startsWith("AT-")) return "ardenne_thermique"
  if (s.startsWith("PL-")) return "polderlucht"
  return undefined
}

/** Builds a valid serial from its parts; used by tests and the generator. */
export const makeSerial = {
  noordwind: (yy: number, ww: number, seq: number) => {
    const digits = `${pad(yy, 2)}${pad(ww, 2)}${pad(seq, 5)}`
    return `NW-${digits.slice(0, 4)}-${digits.slice(4)}-${mod11Check(digits)}`
  },
  ardenne_thermique: (plant: "LG" | "NM", yy: number, seq: number) => {
    const digits = `${pad(yy, 2)}${pad(seq, 6)}`
    return `AT-${plant}-${digits}-${letter23Check(digits)}`
  },
  polderlucht: (yyyy: number, seq: number) => {
    const digits = `${pad(yyyy, 4)}${pad(seq, 6)}`
    return `PL-${digits.slice(0, 4)}-${digits.slice(4)}-${luhnCheck(digits)}`
  }
}

const pad = (n: number, width: number) => String(n).padStart(width, "0")
