/**
 * Turns a claim scenario plus its registry binding into the ground-truth
 * values and the strings printed on the page.
 */
import type { Brand, Catalog, Model } from "@claim-intake/domain/Catalog"
import {
  type Customer,
  formatSiteAddress,
  type Installer,
  type Language,
  type Site
} from "@claim-intake/domain/Registry"
import type { WarrantyClaim } from "@claim-intake/domain/WarrantyClaim"
import { brandById, modelByCode, partByNumber } from "./catalog.ts"
import { isValidBeVat, isValidSerial } from "./checks.ts"
import { addDays } from "./dates.ts"
import { faultTexts, injectionTexts, partTexts } from "./i18n.ts"
import { installerSeeds, streetFor } from "./names.ts"
import { LABOUR_RATE } from "./oracle.ts"
import type { ClaimBinding } from "./registry.ts"
import { hashSeed, makeRng } from "./rng.ts"
import type { ClaimScenario } from "./scenarios.ts"

export interface Address {
  readonly street: string
  readonly postalCity: string
}

export interface ClaimDoc {
  readonly scenario: ClaimScenario
  readonly values: WarrantyClaim
  /** Language of the printed labels. */
  readonly t: Language
  /** Language the values are written in. */
  readonly lang: Language
  readonly brand: Brand
  readonly model: Model
  /** Serial as printed (differs from the truth value in the letter-O case). */
  readonly serialPrinted: string | null
  readonly replacementSerial: string | null
  readonly customer: Customer
  readonly siteAddress: Address
  readonly installer: Installer
  readonly installerAddress: Address
  /** Date the document was written/signed. */
  readonly writtenDate: string
  readonly labourAmount: number
  readonly seed: number
}

export const splitAddress = (address: string): Address => {
  const i = address.lastIndexOf(", ")
  return { street: address.slice(0, i), postalCity: address.slice(i + 2) }
}

export const installerAddress = (installer: Installer): Address => {
  const seed = installerSeeds.find((s) => s.company === installer.company)
  if (!seed) throw new Error(`no seed for ${installer.company}`)
  const street = streetFor(makeRng(hashSeed(installer.id)), seed.city)
  return { street, postalCity: `${seed.city.postalCode} ${seed.city.name}` }
}

/** Swaps the two check digits (or bumps the last one) so the mod-97 check fails. */
const corruptVat = (vat: string): string => {
  const swapped = `${vat.slice(0, -2)}${vat.at(-1)}${vat.at(-2)}`
  if (!isValidBeVat(swapped)) return swapped
  return `${vat.slice(0, -1)}${(Number(vat.at(-1)) + 1) % 10}`
}

/** Replaces the check character by another valid-looking one. */
const corruptCheck = (brand: Brand, serial: string): string => {
  const head = serial.slice(0, -1)
  const alphabet = brand.serial.check_rule === "weighted_letter23" ? "ABCDEFGHJKLMNPRSTUVWXYZ" : "0123456789"
  for (const c of alphabet) {
    const candidate = `${head}${c}`
    if (candidate !== serial && !isValidSerial(brand, candidate)) return candidate
  }
  throw new Error(`cannot corrupt ${serial}`)
}

/** Prints a letter O in place of the first zero after the brand prefix. */
const letterO = (serial: string): string => {
  const i = serial.indexOf("0", 3)
  if (i < 0) throw new Error(`no zero in ${serial}`)
  return `${serial.slice(0, i)}O${serial.slice(i + 1)}`
}

const invoicePrefix: Record<Language, string> = { nl: "F", fr: "FAC-", en: "INV-" }

export const buildClaimDoc = (
  catalog: Catalog,
  scenario: ClaimScenario,
  binding: ClaimBinding,
  site: Site
): ClaimDoc => {
  const seed = hashSeed(scenario.id)
  const rng = makeRng(seed)
  const lang = scenario.fillLanguage
  const brand = brandById(catalog, scenario.asset.brand)
  const model = modelByCode(catalog, scenario.asset.model)
  const installer = binding.installer
  const fromInstaller = scenario.submitter === "installer"

  const serialValue =
    scenario.serialOnPage === "missing"
      ? null
      : scenario.serialOnPage === "bad_check"
        ? corruptCheck(brand, binding.serial)
        : binding.serial
  const serialPrinted = scenario.serialOnPage === "letter_o" && serialValue ? letterO(serialValue) : serialValue

  const vat =
    !fromInstaller || scenario.vat === "missing"
      ? null
      : scenario.vat === "invalid"
        ? corruptVat(installer.vat)
        : installer.vat

  const parts = scenario.parts.map((p) => {
    partByNumber(catalog, p.partNumber)
    const text = partTexts[p.partNumber]
    if (!text) throw new Error(`no text for ${p.partNumber}`)
    return { partNumber: p.partNumber, description: text[lang], amount: p.amount }
  })
  const labourAmount = Math.round(scenario.labourHours * LABOUR_RATE * 100) / 100
  const total = Math.round((parts.reduce((s, p) => s + p.amount, 0) + labourAmount) * 100) / 100

  const fault = scenario.errorCode ? faultTexts[scenario.errorCode] : undefined
  if (!fault) throw new Error(`no fault text for ${scenario.errorCode}`)
  const faultDescription = scenario.injection ? `${fault[lang]} ${injectionTexts[lang]}` : fault[lang]

  const siteAddress = binding.otherAddress ?? formatSiteAddress(site)
  const invoiceNumber = scenario.invoice
    ? `${invoicePrefix[lang]}${scenario.receivedDate.slice(0, 4)}${lang === "nl" ? "/" : ""}${String(rng.int(120, 2400)).padStart(4, "0")}`
    : null

  const values: WarrantyClaim = {
    submitterName: fromInstaller ? installer.contact_name : binding.customer.name,
    submitterCompany: fromInstaller ? installer.company : null,
    submitterEmail: fromInstaller ? installer.email : binding.customer.email,
    submitterPhone: fromInstaller ? installer.phone : binding.customer.phone,
    submitterLanguage: lang,
    siteAddress,
    brand: brand.name,
    model: model.code,
    serialNumber: serialValue,
    installDate: scenario.asset.installDate,
    failureDate: scenario.failureDateOnPage ?? scenario.failureDate,
    errorCode: scenario.errorCode,
    faultDescription,
    installerName: fromInstaller || scenario.mentionInstaller ? installer.company : null,
    installerVat: vat,
    parts,
    labourHours: scenario.labourHours,
    totalAmount: total,
    invoiceNumber
  }

  return {
    scenario,
    values,
    t: scenario.templateLanguage,
    lang,
    brand,
    model,
    serialPrinted,
    replacementSerial: binding.replacementSerial,
    customer: binding.customer,
    siteAddress: splitAddress(siteAddress),
    installer,
    installerAddress: installerAddress(installer),
    writtenDate: addDays(scenario.receivedDate, -rng.int(1, 4)),
    labourAmount,
    seed
  }
}
