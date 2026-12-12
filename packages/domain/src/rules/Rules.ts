/**
 * Validation rules R1–R7. Pure functions from an extracted claim plus
 * reference data to pass / fail / unknown results with a message.
 */
import { type Brand, type Catalog, findBrand, findModel, type Model } from "../Catalog.ts"
import { type Asset, type Contract, formatSiteAddress, type Registry, type Site } from "../Registry.ts"
import type { RuleId, RuleResult, RuleStatus } from "../RuleResult.ts"
import type { WarrantyClaim } from "../WarrantyClaim.ts"
import { daysBetween, formatIsoDate, isAfter, parseIsoDate } from "./Dates.ts"
import { addressMatches } from "./Fuzzy.ts"
import { brandFromSerialPrefix, checkSerial, fixDigitLookalikes, normaliseSerial } from "./Serial.ts"
import { checkBelgianVat } from "./Vat.ts"
import { coverageAt } from "./Warranty.ts"

export interface OtherClaim {
  readonly id: string
  readonly serial: string
  readonly failureDate: string
}

export interface RuleContext {
  readonly catalog: Catalog
  readonly registry: Registry
  /** The date the claim was received, ISO. */
  readonly receivedDate: string
  /** Earlier claims (historical and in the system), excluding this one. */
  readonly otherClaims: ReadonlyArray<OtherClaim>
}

const result = (rule: RuleId, status: RuleStatus, message: string, fields: ReadonlyArray<string>): RuleResult => ({
  rule,
  status,
  message,
  fields
})

export const resolveBrand = (claim: WarrantyClaim, catalog: Catalog): Brand | undefined => {
  const byName = findBrand(catalog, claim.brand)
  if (byName) return byName
  const prefix = claim.serialNumber === null ? undefined : brandFromSerialPrefix(claim.serialNumber)
  return prefix ? catalog.brands.find((b) => b.id === prefix) : undefined
}

export const resolveModel = (claim: WarrantyClaim, catalog: Catalog): Model | undefined =>
  findModel(catalog, claim.model)

export const findAsset = (registry: Registry, serial: string | null): Asset | undefined => {
  if (serial === null) return undefined
  const s = normaliseSerial(serial)
  return registry.assets.find((a) => normaliseSerial(a.serial) === s)
}

const siteOf = (registry: Registry, asset: Asset): Site | undefined =>
  registry.sites.find((s) => s.id === asset.site_id)

const contractOf = (registry: Registry, asset: Asset): Contract | undefined =>
  registry.contracts.find((c) => c.asset_id === asset.id)

// R1 ------------------------------------------------------------------------

export const ruleSerial = (claim: WarrantyClaim, ctx: RuleContext): RuleResult => {
  const fields = ["serialNumber", "brand"]
  if (claim.serialNumber === null) return result("R1", "unknown", "No serial number found on the document.", fields)
  const brand = resolveBrand(claim, ctx.catalog)
  if (!brand) return result("R1", "fail", "Unknown brand: the serial cannot be checked against a brand rule.", fields)
  const check = checkSerial(brand, claim.serialNumber)
  if (check._tag === "Valid") {
    return result("R1", "pass", `${check.normalised} matches the ${brand.name} format ${brand.serial.format}.`, fields)
  }
  const fixed = fixDigitLookalikes(claim.serialNumber)
  const suggestion = fixed !== check.normalised && checkSerial(brand, fixed)._tag === "Valid" ? fixed : undefined
  const hint = suggestion ? ` Did you mean ${suggestion}? (letter/digit look-alike)` : ""
  if (check._tag === "BadFormat") {
    const other = brandFromSerialPrefix(claim.serialNumber)
    const mismatch =
      other !== undefined && other !== brand.id ? ` The serial looks like a ${other.replace("_", " ")} serial.` : ""
    return result(
      "R1",
      "fail",
      `${check.normalised} does not match the ${brand.name} format ${brand.serial.format}.${mismatch}${hint}`,
      fields
    )
  }
  return result("R1", "fail", `${check.normalised}: check character should be ${check.expected}.${hint}`, fields)
}

// R2 ------------------------------------------------------------------------

export const ruleDates = (claim: WarrantyClaim, ctx: RuleContext): RuleResult => {
  const fields = ["installDate", "failureDate"]
  const install = parseIsoDate(claim.installDate)
  const failure = parseIsoDate(claim.failureDate)
  const received = parseIsoDate(ctx.receivedDate)
  if (!install || !failure) {
    const missing = [!install && "install date", !failure && "failure date"].filter(Boolean).join(" and ")
    return result("R2", "unknown", `Missing or unreadable ${missing}.`, fields)
  }
  if (isAfter(install, failure)) {
    return result(
      "R2",
      "fail",
      `Failure date ${claim.failureDate} is before the install date ${claim.installDate}.`,
      fields
    )
  }
  if (received && isAfter(failure, received)) {
    return result(
      "R2",
      "fail",
      `Failure date ${claim.failureDate} is after the received date ${ctx.receivedDate}.`,
      fields
    )
  }
  const model = resolveModel(claim, ctx.catalog)
  if (model && install.year < model.launched) {
    return result(
      "R2",
      "fail",
      `Install date ${claim.installDate} is before the ${model.name} launch year ${model.launched}.`,
      [...fields, "model"]
    )
  }
  return result("R2", "pass", "Install ≤ failure ≤ received, and after the model launch.", fields)
}

// R3 ------------------------------------------------------------------------

export const ruleRegistry = (claim: WarrantyClaim, ctx: RuleContext): RuleResult => {
  const fields = ["serialNumber", "siteAddress"]
  if (claim.serialNumber === null) return result("R3", "unknown", "No serial number to look up.", fields)
  if (claim.siteAddress === null) return result("R3", "unknown", "No site address to compare.", fields)
  const asset = findAsset(ctx.registry, claim.serialNumber)
  if (!asset)
    return result("R3", "fail", `No registered appliance with serial ${normaliseSerial(claim.serialNumber)}.`, fields)
  const site = siteOf(ctx.registry, asset)
  if (!site) return result("R3", "fail", "The registered appliance has no known site.", fields)
  const registered = formatSiteAddress(site)
  if (!addressMatches(claim.siteAddress, registered)) {
    return result("R3", "fail", `Appliance is registered at ${registered}, not at the claimed site.`, fields)
  }
  const model = resolveModel(claim, ctx.catalog)
  if (model && model.code !== asset.model) {
    return result("R3", "fail", `Serial is registered as a ${asset.model}, but the claim says ${model.code}.`, [
      ...fields,
      "model"
    ])
  }
  return result("R3", "pass", `Registered at ${registered}.`, fields)
}

// R4 ------------------------------------------------------------------------

export const ruleWarranty = (claim: WarrantyClaim, ctx: RuleContext): RuleResult => {
  const fields = ["installDate", "failureDate", "brand"]
  const brand = resolveBrand(claim, ctx.catalog)
  const failure = parseIsoDate(claim.failureDate)
  if (!brand || !failure) return result("R4", "unknown", "Brand or failure date missing.", fields)
  const asset = findAsset(ctx.registry, claim.serialNumber)
  const install = parseIsoDate(asset?.install_date ?? claim.installDate)
  if (!install) return result("R4", "unknown", "No install date in the registry or on the document.", fields)
  if (isAfter(install, failure)) {
    return result("R4", "unknown", `Failure date is before the install date ${formatIsoDate(install)}; see R2.`, fields)
  }
  const contract = asset ? contractOf(ctx.registry, asset) : undefined
  const coverage = coverageAt(install, failure, brand.claim_policy, contract)
  const source = asset ? "registry install date" : "install date on the document"
  switch (coverage._tag) {
    case "Base":
      return result("R4", "pass", `In base warranty until ${coverage.until} (${source}).`, fields)
    case "Extended":
      return result("R4", "pass", `In extended warranty until ${coverage.until}: contract with annual service.`, fields)
    case "Expired":
      if (!asset && coverage.reason !== "beyond_extended") {
        return result(
          "R4",
          "unknown",
          `Base warranty ended ${coverage.baseUntil}; the appliance is not in the registry, so the extended warranty can't be checked.`,
          fields
        )
      }
      return result("R4", "fail", coverage.detail, fields)
  }
}

// R5 ------------------------------------------------------------------------

export const ruleDuplicate = (claim: WarrantyClaim, ctx: RuleContext, windowDays = 30): RuleResult => {
  const fields = ["serialNumber", "failureDate"]
  const failure = parseIsoDate(claim.failureDate)
  if (claim.serialNumber === null || !failure) return result("R5", "unknown", "Serial or failure date missing.", fields)
  const serial = normaliseSerial(claim.serialNumber)
  const dup = ctx.otherClaims.find((o) => {
    if (normaliseSerial(o.serial) !== serial) return false
    const d = parseIsoDate(o.failureDate)
    return d !== undefined && Math.abs(daysBetween(d, failure)) <= windowDays
  })
  if (dup) {
    return result(
      "R5",
      "fail",
      `Possible duplicate of claim ${dup.id} (failure ${dup.failureDate}, same serial).`,
      fields
    )
  }
  return result("R5", "pass", `No other claim for this serial within ${windowDays} days.`, fields)
}

// R6 ------------------------------------------------------------------------

export const rulePolicy = (claim: WarrantyClaim, ctx: RuleContext): RuleResult => {
  const partFields = claim.parts.flatMap((_, i) => [`parts.${i}.partNumber`, `parts.${i}.amount`])
  const fields = ["model", "labourHours", "errorCode", "totalAmount", ...partFields]
  const model = resolveModel(claim, ctx.catalog)
  if (!model) return result("R6", "unknown", "Model not recognised, so parts can't be checked.", fields)
  const brand = ctx.catalog.brands.find((b) => b.id === model.brand)
  const claimedBrand = resolveBrand(claim, ctx.catalog)
  const problems: Array<string> = []
  const unknowns: Array<string> = []
  if (claimedBrand && claimedBrand.id !== model.brand)
    problems.push(`${model.code} is not a ${claimedBrand.name} model`)
  claim.parts.forEach((line, i) => {
    if (line.partNumber === null) {
      problems.push(`part line ${i + 1} has no part number`)
      return
    }
    const pn = line.partNumber.toUpperCase().replace(/\s+/g, "")
    const part = ctx.catalog.parts.find((p) => p.part_number === pn)
    if (!part) problems.push(`${pn} is not in the parts catalogue`)
    else if (!model.parts.includes(part.part_number)) problems.push(`${pn} is not valid for ${model.name}`)
    else if (line.amount === null) unknowns.push(`no amount for ${pn}`)
    else if (line.amount <= 0) problems.push(`${pn} has a non-positive amount`)
    else if (line.amount > part.max_amount) {
      problems.push(`${pn} claimed €${line.amount.toFixed(2)} exceeds the €${part.max_amount} cap`)
    }
  })
  if (claim.labourHours !== null) {
    const code = brand?.error_codes.find((c) => c.code.toUpperCase() === claim.errorCode?.trim().toUpperCase())
    const max = code?.max_labour_hours ?? brand?.claim_policy.default_max_labour_hours ?? 4
    if (claim.labourHours < 0) problems.push("negative labour hours")
    else if (claim.labourHours > max) {
      problems.push(`${claim.labourHours} h labour exceeds the ${max} h allowed${code ? ` for ${code.code}` : ""}`)
    }
  }
  if (claim.totalAmount !== null && claim.totalAmount <= 0) problems.push("the total is not positive")
  // An empty parts list may mean labour only, or an incomplete extraction.
  if (claim.parts.length === 0 && !claim.labourHours) unknowns.push("no parts or labour to verify the total")
  if (claim.totalAmount !== null && claim.totalAmount > 0 && unknowns.length === 0) {
    const rate = brand?.claim_policy.labour_rate_eur ?? 0
    const expected = claim.parts.reduce((n, l) => n + (l.amount ?? 0), 0) + (claim.labourHours ?? 0) * rate
    if (Math.abs(expected - claim.totalAmount) > 1) {
      problems.push(`total €${claim.totalAmount.toFixed(2)} doesn't match parts + labour (€${expected.toFixed(2)})`)
    }
  }
  if (problems.length > 0) return result("R6", "fail", `${capitalise(problems.join("; "))}.`, fields)
  if (unknowns.length > 0) return result("R6", "unknown", `${capitalise(unknowns.join("; "))}.`, fields)
  return result("R6", "pass", "Parts valid for the model, amounts within policy, total adds up.", fields)
}

// R7 ------------------------------------------------------------------------

export const ruleVat = (claim: WarrantyClaim): RuleResult => {
  const fields = ["installerVat"]
  const isInstaller = claim.submitterCompany !== null || claim.installerName !== null
  if (claim.installerVat === null) {
    return isInstaller
      ? result("R7", "unknown", "Installer submission without a VAT number.", fields)
      : result("R7", "pass", "Not an installer submission; no VAT number needed.", fields)
  }
  const check = checkBelgianVat(claim.installerVat)
  switch (check._tag) {
    case "Valid":
      return result("R7", "pass", `${check.normalised} is a valid Belgian VAT number.`, fields)
    case "BadFormat":
      return result("R7", "fail", `${check.normalised} is not in the BE0123456789 format.`, fields)
    case "BadCheck":
      return result("R7", "fail", `${check.normalised} fails the mod-97 check.`, fields)
  }
}

export const evaluateRules = (claim: WarrantyClaim, ctx: RuleContext): ReadonlyArray<RuleResult> => [
  ruleSerial(claim, ctx),
  ruleDates(claim, ctx),
  ruleRegistry(claim, ctx),
  ruleWarranty(claim, ctx),
  ruleDuplicate(claim, ctx),
  rulePolicy(claim, ctx),
  ruleVat(claim)
]

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
