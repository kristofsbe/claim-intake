/** ISO `YYYY-MM-DD` date helpers in UTC, so nothing depends on the local time zone. */

const DAY_MS = 86_400_000

export const parseIso = (iso: string): Date => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) throw new Error(`not an ISO date: ${iso}`)
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
}

export const toIso = (d: Date): string => d.toISOString().slice(0, 10)

export const addDays = (iso: string, days: number): string => toIso(new Date(parseIso(iso).getTime() + days * DAY_MS))

/** Adds calendar months, clamping the day to the end of the target month. */
export const addMonths = (iso: string, months: number): string => {
  const d = parseIso(iso)
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay))
  return toIso(target)
}

export const addYears = (iso: string, years: number): string => addMonths(iso, years * 12)

/** Whole days from `a` to `b` (positive when b is later). */
export const diffDays = (a: string, b: string): number =>
  Math.round((parseIso(b).getTime() - parseIso(a).getTime()) / DAY_MS)

export const yearOf = (iso: string): number => Number(iso.slice(0, 4))

/** ISO 8601 week number (1..53). */
export const isoWeek = (iso: string): number => {
  const d = parseIso(iso)
  const day = d.getUTCDay() === 0 ? 7 : d.getUTCDay()
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1)
  return Math.ceil(((d.getTime() - yearStart) / DAY_MS + 1) / 7)
}

export const randomDateBetween = (from: string, to: string, unit: () => number): string =>
  addDays(from, Math.floor(unit() * (diffDays(from, to) + 1)))
