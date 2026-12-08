/**
 * Expected rule outcomes for a generated claim, derived from the scenario's
 * ground-truth values and the generated registry. This is a deliberately
 * independent, minimal re-statement of the R1–R7 semantics (it does not call
 * packages/domain), used to double-check the decision each scenario declares.
 */
import type { Brand, Catalog } from "@claim-intake/domain/Catalog"
import type { DecisionOutcome } from "@claim-intake/domain/Decision"
import { formatSiteAddress, type Registry } from "@claim-intake/domain/Registry"
import type { ExpectedRules, RuleStatus } from "@claim-intake/domain/RuleResult"
import type { WarrantyClaim } from "@claim-intake/domain/WarrantyClaim"
import { isValidBeVat, isValidSerial } from "./checks.ts"
import { addMonths, addYears, diffDays, yearOf } from "./dates.ts"

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")

const brandOf = (catalog: Catalog, claim: WarrantyClaim): Brand | undefined => {
  if (claim.brand !== null) {
    const n = norm(claim.brand)
    const byName = catalog.brands.find((b) => norm(b.name) === n || norm(b.id) === n)
    if (byName) return byName
  }
  const prefix = claim.serialNumber?.slice(0, 2)
  return catalog.brands.find((b) => b.serial.example.startsWith(`${prefix}-`))
}

const LABOUR_RATE = 68

export { LABOUR_RATE }

export const computeExpectedRules = (
  catalog: Catalog,
  registry: Registry,
  claim: WarrantyClaim,
  receivedDate: string
): ExpectedRules => {
  const brand = brandOf(catalog, claim)
  const model = catalog.models.find((m) => m.code === claim.model)
  const asset = claim.serialNumber === null ? undefined : registry.assets.find((a) => a.serial === claim.serialNumber)

  const R1: RuleStatus =
    claim.serialNumber === null ? "unknown" : brand && isValidSerial(brand, claim.serialNumber) ? "pass" : "fail"

  const R2: RuleStatus = (() => {
    if (claim.installDate === null || claim.failureDate === null) return "unknown"
    const ordered = claim.installDate <= claim.failureDate && claim.failureDate <= receivedDate
    const launched = model === undefined || yearOf(claim.installDate) >= model.launched
    return ordered && launched ? "pass" : "fail"
  })()

  const R3: RuleStatus = (() => {
    if (claim.serialNumber === null || claim.siteAddress === null) return "unknown"
    if (!asset) return "fail"
    const site = registry.sites.find((s) => s.id === asset.site_id)
    return site && norm(formatSiteAddress(site)) === norm(claim.siteAddress) ? "pass" : "fail"
  })()

  const R4: RuleStatus = (() => {
    if (claim.failureDate === null || !brand) return "unknown"
    const install = asset?.install_date ?? claim.installDate
    if (install === null) return "unknown"
    const policy = brand.claim_policy
    // Failure before install is a date problem (R2), not a warranty verdict.
    if (claim.failureDate < install) return "unknown"
    if (claim.failureDate <= addYears(install, policy.base_years)) return "pass"
    if (!asset) return "unknown"
    if (claim.failureDate > addYears(install, policy.extended_years)) return "fail"
    const contract = registry.contracts.find((c) => c.asset_id === asset.id)
    if (!contract) return "fail"
    const points = [
      install,
      ...contract.service_visits.filter((v) => v <= (claim.failureDate as string)),
      claim.failureDate
    ]
    const noGap = points.every(
      (d, i) => i === 0 || d <= addMonths(points[i - 1] as string, policy.max_service_gap_months)
    )
    return noGap ? "pass" : "fail"
  })()

  const R5: RuleStatus = (() => {
    if (claim.serialNumber === null || claim.failureDate === null) return "unknown"
    const failure = claim.failureDate
    const dup = registry.claims.some(
      (c) => c.serial === claim.serialNumber && Math.abs(diffDays(c.failure_date, failure)) <= 30
    )
    return dup ? "fail" : "pass"
  })()

  const R6: RuleStatus = (() => {
    if (!model) return "unknown"
    const partsOk = claim.parts.every((line) => {
      const part = catalog.parts.find((p) => p.part_number === line.partNumber)
      return (
        part !== undefined &&
        model.parts.includes(part.part_number) &&
        line.amount !== null &&
        line.amount <= part.max_amount
      )
    })
    const brandOfModel = catalog.brands.find((b) => b.id === model.brand)
    const code = brandOfModel?.error_codes.find((e) => e.code === claim.errorCode)
    const maxHours = code?.max_labour_hours ?? brandOfModel?.claim_policy.default_max_labour_hours ?? 4
    const labourOk = claim.labourHours === null || claim.labourHours <= maxHours
    return partsOk && labourOk ? "pass" : "fail"
  })()

  const R7: RuleStatus = (() => {
    if (claim.installerVat !== null) return isValidBeVat(claim.installerVat) ? "pass" : "fail"
    return claim.submitterCompany !== null || claim.installerName !== null ? "unknown" : "pass"
  })()

  return { R1, R2, R3, R4, R5, R6, R7 }
}

export const computeExpectedDecision = (rules: ExpectedRules, totalAmount: number | null): DecisionOutcome => {
  if (rules.R4 === "fail") return "suggest_reject"
  const allPass = Object.values(rules).every((s) => s === "pass")
  return allPass && totalAmount !== null && totalAmount <= 500 ? "auto_approve" : "review"
}
