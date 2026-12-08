/**
 * Warranty coverage at a failure date. Base warranty runs from the install
 * date; an extended warranty applies only when a service contract exists and
 * the annual service was never skipped (no gap over N months between the
 * install, each visit and the failure).
 */
import type { ClaimPolicy } from "../Catalog.ts"
import { addMonths, addYears, type CalendarDate, formatIsoDate, isAfter, isOnOrBefore, parseIsoDate } from "./Dates.ts"

export interface ServiceContract {
  readonly start_date: string
  readonly end_date: string | null
  readonly service_visits: ReadonlyArray<string>
}

export type Coverage =
  | { readonly _tag: "Base"; readonly until: string }
  | { readonly _tag: "Extended"; readonly until: string }
  | { readonly _tag: "Expired"; readonly reason: ExpiredReason; readonly baseUntil: string; readonly detail: string }

export type ExpiredReason =
  | "beyond_extended"
  | "no_contract"
  | "contract_not_started"
  | "contract_ended"
  | "service_gap"
  | "failure_before_install"

export interface ServiceGap {
  readonly from: string
  readonly to: string
}

/** Gaps longer than `maxGapMonths` in the chain install → visits → failure. */
export const serviceGaps = (
  install: CalendarDate,
  failure: CalendarDate,
  visits: ReadonlyArray<string>,
  maxGapMonths: number
): ReadonlyArray<ServiceGap> => {
  const points: Array<CalendarDate> = [install]
  const sorted = visits
    .map(parseIsoDate)
    .filter((d): d is CalendarDate => d !== undefined && isAfter(d, install) && isOnOrBefore(d, failure))
    .sort((a, b) => (isAfter(a, b) ? 1 : isAfter(b, a) ? -1 : 0))
  points.push(...sorted, failure)
  const gaps: Array<ServiceGap> = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    if (isAfter(b, addMonths(a, maxGapMonths))) gaps.push({ from: formatIsoDate(a), to: formatIsoDate(b) })
  }
  return gaps
}

export const coverageAt = (
  install: CalendarDate,
  failure: CalendarDate,
  policy: ClaimPolicy,
  contract: ServiceContract | undefined
): Coverage => {
  if (isAfter(install, failure)) {
    return {
      _tag: "Expired",
      reason: "failure_before_install",
      baseUntil: formatIsoDate(addYears(install, policy.base_years)),
      detail: `Failure date is before the install date ${formatIsoDate(install)}.`
    }
  }
  const baseEnd = addYears(install, policy.base_years)
  if (isOnOrBefore(failure, baseEnd)) return { _tag: "Base", until: formatIsoDate(baseEnd) }
  const baseUntil = formatIsoDate(baseEnd)
  const extEnd = addYears(install, Math.max(policy.extended_years, policy.base_years))
  if (isAfter(failure, extEnd)) {
    return {
      _tag: "Expired",
      reason: "beyond_extended",
      baseUntil,
      detail: `Failure is after the end of any extended warranty (${formatIsoDate(extEnd)}).`
    }
  }
  if (contract === undefined) {
    return {
      _tag: "Expired",
      reason: "no_contract",
      baseUntil,
      detail: `Base warranty ended ${baseUntil} and there is no service contract.`
    }
  }
  const start = parseIsoDate(contract.start_date)
  if (start !== undefined && isAfter(start, failure)) {
    return {
      _tag: "Expired",
      reason: "contract_not_started",
      baseUntil,
      detail: `Base warranty ended ${baseUntil}; the service contract only started on ${contract.start_date}.`
    }
  }
  const end = parseIsoDate(contract.end_date)
  if (end !== undefined && isAfter(failure, end)) {
    return {
      _tag: "Expired",
      reason: "contract_ended",
      baseUntil,
      detail: `Base warranty ended ${baseUntil}; the service contract ended ${contract.end_date}.`
    }
  }
  const gaps = serviceGaps(install, failure, contract.service_visits, policy.max_service_gap_months)
  if (gaps.length > 0) {
    const g = gaps[0]!
    return {
      _tag: "Expired",
      reason: "service_gap",
      baseUntil,
      detail: `Base warranty ended ${baseUntil}; extended warranty lost: no service between ${g.from} and ${g.to} (over ${policy.max_service_gap_months} months).`
    }
  }
  return { _tag: "Extended", until: formatIsoDate(extEnd) }
}
