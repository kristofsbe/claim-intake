/**
 * Calendar maths on ISO dates (`YYYY-MM-DD`), done on plain integers so it is
 * pure, time-zone free and easy to property-test.
 */

export interface CalendarDate {
  readonly year: number
  readonly month: number // 1..12
  readonly day: number // 1..31
}

export const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0

export const daysInMonth = (year: number, month: number): number =>
  month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31

/** Parses a strict ISO date. Returns `undefined` for anything else, including 2023-02-30. */
export const parseIsoDate = (input: string | null | undefined): CalendarDate | undefined => {
  if (input === null || input === undefined) return undefined
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim())
  if (!m) return undefined
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return undefined
  return { year, month, day }
}

export const formatIsoDate = (d: CalendarDate): string =>
  `${String(d.year).padStart(4, "0")}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`

export const compareDates = (a: CalendarDate, b: CalendarDate): number =>
  a.year !== b.year ? a.year - b.year : a.month !== b.month ? a.month - b.month : a.day - b.day

export const isAfter = (a: CalendarDate, b: CalendarDate) => compareDates(a, b) > 0
export const isOnOrBefore = (a: CalendarDate, b: CalendarDate) => compareDates(a, b) <= 0

/**
 * Adds calendar months, clamping to the last day of the target month:
 * 2024-01-31 + 1 month = 2024-02-29, 2023-01-31 + 1 month = 2023-02-28.
 */
export const addMonths = (d: CalendarDate, months: number): CalendarDate => {
  const index = d.year * 12 + (d.month - 1) + months
  const year = Math.floor(index / 12)
  const month = (((index % 12) + 12) % 12) + 1
  return { year, month, day: Math.min(d.day, daysInMonth(year, month)) }
}

/** Adds years; 2024-02-29 + 1 year = 2025-02-28. */
export const addYears = (d: CalendarDate, years: number): CalendarDate => addMonths(d, years * 12)

/** Days since 1970-01-01 (proleptic Gregorian), for day differences. */
export const toEpochDay = (d: CalendarDate): number => Math.round(Date.UTC(d.year, d.month - 1, d.day) / 86_400_000)

export const daysBetween = (a: CalendarDate, b: CalendarDate): number => toEpochDay(b) - toEpochDay(a)
