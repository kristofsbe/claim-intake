/**
 * Serial number and VAT number arithmetic, implemented from the rules in
 * `data/brands.json` (`check_rule_doc`) and the Belgian VAT mod-97 rule.
 */
import type { Brand, BrandId } from "@claim-intake/domain/Catalog"

const AT_LETTERS = "ABCDEFGHJKLMNPRSTUVWXYZ"

const digitsOf = (s: string): Array<number> => [...s].map(Number)

/** Noordwind mod11: weights 10..2 over YYWWNNNNN; 10 is written X. */
export const mod11Check = (nineDigits: string): string => {
  const s = digitsOf(nineDigits).reduce((acc, d, i) => acc + d * (10 - i), 0)
  const c = (11 - (s % 11)) % 11
  return c === 10 ? "X" : String(c)
}

/** Ardenne Thermique: digit × position (1..8), letter at S mod 23. */
export const weightedLetter23Check = (eightDigits: string): string => {
  const s = digitsOf(eightDigits).reduce((acc, d, i) => acc + d * (i + 1), 0)
  return AT_LETTERS[s % 23] as string
}

/** Polderlucht: standard Luhn check digit over YYYYNNNNNN. */
export const luhnCheck = (tenDigits: string): string => {
  const ds = digitsOf(tenDigits).reverse()
  const s = ds.reduce((acc, d, i) => {
    if (i % 2 === 0) {
      const dd = d * 2
      return acc + (dd > 9 ? dd - 9 : dd)
    }
    return acc + d
  }, 0)
  return String((10 - (s % 10)) % 10)
}

export interface SerialParts {
  /** Two-digit production year (four digits for Polderlucht). */
  readonly year: string
  readonly week?: string
  readonly plant?: "LG" | "NM"
  readonly sequence: string
}

/** Builds a serial with a correct check character for the brand. */
export const makeSerial = (brand: BrandId, p: SerialParts): string => {
  switch (brand) {
    case "noordwind": {
      const body = `${p.year}${p.week ?? "01"}${p.sequence}`
      return `NW-${p.year}${p.week ?? "01"}-${p.sequence}-${mod11Check(body)}`
    }
    case "ardenne_thermique": {
      const body = `${p.year}${p.sequence}`
      return `AT-${p.plant ?? "LG"}-${body}-${weightedLetter23Check(body)}`
    }
    case "polderlucht": {
      const body = `${p.year}${p.sequence}`
      return `PL-${p.year}-${p.sequence}-${luhnCheck(body)}`
    }
  }
}

/** True when the serial matches the brand's regex and its check character is right. */
export const isValidSerial = (brand: Brand, serial: string): boolean => {
  const m = new RegExp(brand.serial.regex).exec(serial)
  if (!m) return false
  switch (brand.serial.check_rule) {
    case "mod11":
      return mod11Check(`${m[1]}${m[2]}${m[3]}`) === m[4]
    case "weighted_letter23":
      return weightedLetter23Check(`${m[2]}${m[3]}`) === m[4]
    case "luhn":
      return luhnCheck(`${m[1]}${m[2]}`) === m[3]
  }
}

/** Belgian VAT: `BE` + 10 digits, last two = 97 − (first eight mod 97). */
export const isValidBeVat = (vat: string): boolean => {
  const m = /^BE([01]\d{7})(\d{2})$/.exec(vat)
  if (!m) return false
  return 97 - (Number(m[1]) % 97) === Number(m[2])
}

/** Builds a valid BE VAT number from the first eight digits (starting with 0). */
export const makeBeVat = (firstEight: string): string => {
  if (!/^[01]\d{7}$/.test(firstEight)) throw new Error(`bad VAT base ${firstEight}`)
  const check = 97 - (Number(firstEight) % 97)
  return `BE${firstEight}${String(check).padStart(2, "0")}`
}
