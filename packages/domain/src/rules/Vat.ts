/**
 * Belgian VAT numbers: "BE" + 10 digits starting with 0 or 1, where the last
 * two digits equal 97 − (first eight digits mod 97).
 */

export const normaliseVat = (raw: string): string => raw.toUpperCase().replace(/[\s.\-/]/g, "")

export type VatCheck =
  | { readonly _tag: "Valid"; readonly normalised: string }
  | { readonly _tag: "BadFormat"; readonly normalised: string }
  | { readonly _tag: "BadCheck"; readonly normalised: string }

export const checkBelgianVat = (raw: string): VatCheck => {
  let normalised = normaliseVat(raw)
  // Old 9-digit numbers get a leading zero.
  if (/^BE\d{9}$/.test(normalised)) normalised = `BE0${normalised.slice(2)}`
  if (!/^BE[01]\d{9}$/.test(normalised)) return { _tag: "BadFormat", normalised }
  const body = Number(normalised.slice(2, 10))
  const check = Number(normalised.slice(10))
  return 97 - (body % 97) === check ? { _tag: "Valid", normalised } : { _tag: "BadCheck", normalised }
}

export const makeBelgianVat = (body8: number): string => {
  const body = String(body8).padStart(8, "0")
  const check = 97 - (Number(body) % 97)
  return `BE${body}${String(check).padStart(2, "0")}`
}

export const formatBelgianVat = (normalised: string): string =>
  `${normalised.slice(0, 2)} ${normalised.slice(2, 6)}.${normalised.slice(6, 9)}.${normalised.slice(9)}`
