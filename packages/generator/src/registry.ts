/**
 * Deterministic asset registry: customers, sites, installers, assets, service
 * contracts and historical claims. The appliances the documents talk about
 * (the scenario fixtures) are planted first, with exactly the contract and
 * claim history their scenario needs; random assets fill up the rest.
 *
 * Run directly (`node src/registry.ts`) to only rewrite `data/registry/`.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import type { BrandId, Catalog, Model } from "@claim-intake/domain/Catalog"
import {
  type Asset,
  type Contract,
  type Customer,
  formatSiteAddress,
  type HistoricalClaim,
  type Installer,
  type Language,
  type Registry,
  RegistryFiles,
  type Site
} from "@claim-intake/domain/Registry"
import { Schema } from "effect"
import { dataDir, loadCatalog } from "./catalog.ts"
import { makeBeVat, makeSerial } from "./checks.ts"
import { addDays, addMonths, diffDays, isoWeek, randomDateBetween, yearOf } from "./dates.ts"
import {
  asciiSlug,
  citiesFor,
  emailDomains,
  firstNames,
  installerSeeds,
  landlinePhone,
  lastNames,
  mobilePhone,
  streetFor
} from "./names.ts"
import { makeRng, type Rng } from "./rng.ts"
import { type AssetFixture, scenarios as allScenarios, type Scenario } from "./scenarios.ts"

export const REGISTRY_SEED = 20261201
const CUSTOMER_COUNT = 80
const EXTRA_SITES = 10
const ASSET_COUNT = 120
const CLAIM_COUNT = 25
const LAST_REGISTRY_DATE = "2026-11-30"

/** What a claim scenario is bound to in the registry. */
export interface ClaimBinding {
  /** The appliance's real serial (also when it is not registered). */
  readonly serial: string
  readonly asset: Asset | null
  readonly contract: Contract | null
  readonly site: Site
  readonly customer: Customer
  readonly installer: Installer
  /** Serial of the replacement unit (two-serials case). */
  readonly replacementSerial: string | null
  /** A different address, for the wrong-site case. */
  readonly otherAddress: string | null
}

/** Registry records a non-claim document refers to (addressee, appliance). */
export interface NonClaimBinding {
  readonly customer: Customer
  readonly site: Site
  readonly installer: Installer
  readonly asset: Asset
}

export interface GeneratedRegistry {
  readonly registry: Registry
  readonly claims: ReadonlyMap<string, ClaimBinding>
  readonly nonClaims: ReadonlyMap<string, NonClaimBinding>
}

const pad = (n: number, width: number) => String(n).padStart(width, "0")

const personName = (rng: Rng, language: Language) => ({
  first: rng.pick(firstNames[language]),
  last: rng.pick(lastNames[language])
})

const serialFor = (rng: Rng, brand: BrandId, installDate: string, taken: Set<string>): string => {
  for (;;) {
    const produced = addDays(installDate, -rng.int(14, 150))
    const yy = String(yearOf(produced)).slice(2)
    const serial =
      brand === "noordwind"
        ? makeSerial(brand, { year: yy, week: pad(isoWeek(produced), 2), sequence: pad(rng.int(1, 29_999), 5) })
        : brand === "ardenne_thermique"
          ? makeSerial(brand, { year: yy, plant: rng.chance(0.6) ? "LG" : "NM", sequence: pad(rng.int(1, 89_999), 6) })
          : makeSerial(brand, { year: String(yearOf(produced)), sequence: pad(rng.int(1, 49_999), 6) })
    if (!taken.has(serial)) {
      taken.add(serial)
      return serial
    }
  }
}

/**
 * Annual service visits after `installDate`, before `until`. Steps are 11–13
 * months; with `gapAfter` set, the step after that visit is 19–22 months.
 */
const serviceVisits = (rng: Rng, installDate: string, until: string, gapAfter: number | null): Array<string> => {
  const visits: Array<string> = []
  let next = addDays(installDate, rng.int(320, 375))
  while (next < until) {
    visits.push(next)
    next = visits.length === gapAfter ? addMonths(next, rng.int(19, 22)) : addDays(next, rng.int(335, 390))
  }
  return visits
}

export const buildRegistry = (
  catalog: Catalog,
  scenarios: ReadonlyArray<Scenario> = allScenarios
): GeneratedRegistry => {
  const rng = makeRng(REGISTRY_SEED)

  // Installers.
  const installers: Array<Installer> = installerSeeds.map((seed, i) => {
    const contact = personName(rng, seed.language)
    return {
      id: `INS-${pad(i + 1, 3)}`,
      company: seed.company,
      contact_name: `${contact.first} ${contact.last}`,
      vat: makeBeVat(`0${rng.int(4, 9)}${pad(rng.int(0, 999_999), 6)}`),
      email: `${asciiSlug(contact.first)}@${seed.domain}`,
      phone: landlinePhone(rng, seed.city.postalCode),
      language: seed.language
    }
  })

  // Customers and their sites.
  const languages: Array<Language> = rng.shuffle([
    ...Array<Language>(50).fill("nl"),
    ...Array<Language>(20).fill("fr"),
    ...Array<Language>(10).fill("en")
  ])
  const customers: Array<Customer> = languages.slice(0, CUSTOMER_COUNT).map((language, i) => {
    const p = personName(rng, language)
    return {
      id: `CUS-${pad(i + 1, 4)}`,
      name: `${p.first} ${p.last}`,
      email: `${asciiSlug(p.first)}.${asciiSlug(p.last)}@${rng.pick(emailDomains)}`,
      phone: mobilePhone(rng),
      language
    }
  })
  const siteAddresses = new Set<string>()
  const newSite = (customer: Customer, id: string): Site => {
    for (;;) {
      const city = rng.pick(citiesFor(customer.language))
      const site: Site = {
        id,
        customer_id: customer.id,
        street: streetFor(rng, city),
        postal_code: city.postalCode,
        city: city.name
      }
      const key = formatSiteAddress(site).toLowerCase()
      if (!siteAddresses.has(key)) {
        siteAddresses.add(key)
        return site
      }
    }
  }
  const sites: Array<Site> = customers.map((c, i) => newSite(c, `SIT-${pad(i + 1, 4)}`))
  for (let i = 0; i < EXTRA_SITES; i++) {
    sites.push(newSite(rng.pick(customers), `SIT-${pad(sites.length + 1, 4)}`))
  }
  const customerById = new Map(customers.map((c) => [c.id, c]))
  const customerOf = (site: Site) => customerById.get(site.customer_id) as Customer

  // Planted fixtures for the claim scenarios.
  const serials = new Set<string>()
  const usedSites = new Set<string>()
  const pickSite = (language: Language): Site => {
    const free = sites.filter((s) => !usedSites.has(s.id) && customerOf(s).language === language)
    const site = rng.pick(free)
    usedSites.add(site.id)
    return site
  }
  const installerTurn = new Map<Language, number>()
  const pickInstaller = (language: Language): Installer => {
    const pool = installers.filter((i) => i.language === language)
    const turn = installerTurn.get(language) ?? 0
    installerTurn.set(language, turn + 1)
    return pool[turn % pool.length] as Installer
  }

  interface Draft {
    readonly asset: Omit<Asset, "id">
    readonly contract: Omit<Contract, "id" | "asset_id"> | null
    readonly history: ReadonlyArray<Omit<HistoricalClaim, "id" | "serial">>
    readonly scenarioId: string | null
  }
  const drafts: Array<Draft> = []
  const fixtureDrafts = new Map<string, { draft: Draft | null; binding: Omit<ClaimBinding, "asset" | "contract"> }>()

  const contractFor = (fixture: AssetFixture, until: string): Draft["contract"] =>
    fixture.contract === "none"
      ? null
      : {
          start_date: addDays(fixture.installDate, rng.int(0, 21)),
          end_date: null,
          service_visits: serviceVisits(rng, fixture.installDate, until, fixture.contract === "gap" ? 2 : null)
        }

  for (const scenario of scenarios) {
    if (scenario.kind !== "claim") continue
    const fixture = scenario.asset
    const site = pickSite(scenario.fillLanguage)
    const installer = pickInstaller(scenario.fillLanguage)
    const serial = serialFor(rng, fixture.brand, fixture.installDate, serials)
    const replacementSerial = scenario.replacementSerial
      ? serialFor(rng, fixture.brand, addDays(scenario.failureDate, 20), serials)
      : null
    let otherAddress: string | null = null
    if (scenario.wrongSiteAddress) {
      const other = newSite(customerOf(site), "tmp")
      otherAddress = formatSiteAddress(other)
    }
    const draft: Draft | null = fixture.registered
      ? {
          asset: {
            serial,
            brand: fixture.brand,
            model: fixture.model,
            site_id: site.id,
            install_date: fixture.installDate,
            installer_id: scenario.submitter === "installer" || scenario.mentionInstaller ? installer.id : null
          },
          contract: contractFor(fixture, addDays(scenario.failureDate, -20)),
          history: fixture.history ?? [],
          scenarioId: scenario.id
        }
      : null
    if (draft) drafts.push(draft)
    fixtureDrafts.set(scenario.id, {
      draft,
      binding: { serial, site, customer: customerOf(site), installer, replacementSerial, otherAddress }
    })
  }

  // Random assets: every site gets one, then fill up to ASSET_COUNT.
  const modelsFrom2015 = catalog.models
  const randomAsset = (site: Site): Draft => {
    const brand: BrandId = rng.chance(0.45) ? "noordwind" : rng.chance(0.6) ? "ardenne_thermique" : "polderlucht"
    const model = rng.pick(modelsFrom2015.filter((m: Model) => m.brand === brand))
    const installDate = randomDateBetween(`${Math.max(2015, model.launched)}-01-01`, "2025-12-31", rng.next)
    const contract =
      rng.chance(0.6) && diffDays(installDate, LAST_REGISTRY_DATE) > 400
        ? (() => {
            const ended = rng.chance(0.12)
            const until = ended
              ? randomDateBetween(addDays(installDate, 500), LAST_REGISTRY_DATE, rng.next)
              : LAST_REGISTRY_DATE
            const visits = serviceVisits(rng, installDate, until, rng.chance(0.2) ? rng.int(1, 3) : null)
            const last = visits.at(-1)
            return {
              start_date: addDays(installDate, rng.int(0, 60)),
              end_date: ended && last !== undefined ? addDays(last, 365) : null,
              service_visits: visits
            }
          })()
        : null
    return {
      asset: {
        serial: serialFor(rng, brand, installDate, serials),
        brand,
        model: model.code,
        site_id: site.id,
        install_date: installDate,
        installer_id: rng.chance(0.8) ? rng.pick(installers).id : null
      },
      contract,
      history: [],
      scenarioId: null
    }
  }
  const sitesWithAsset = new Set(drafts.map((d) => d.asset.site_id))
  for (const site of sites) {
    if (!sitesWithAsset.has(site.id)) drafts.push(randomAsset(site))
  }
  while (drafts.length < ASSET_COUNT) drafts.push(randomAsset(rng.pick(sites)))

  // Random historical claims on random (non-fixture) assets.
  const randomDrafts = drafts.filter((d) => d.scenarioId === null)
  const plantedClaims = drafts.reduce((n, d) => n + d.history.length, 0)
  const extraHistory = new Map<Draft, Array<Omit<HistoricalClaim, "id" | "serial">>>()
  for (let i = plantedClaims; i < CLAIM_COUNT; i++) {
    const draft = rng.pick(randomDrafts.filter((d) => diffDays(d.asset.install_date, "2026-08-15") > 120))
    const failure = randomDateBetween(addDays(draft.asset.install_date, 60), "2026-08-15", rng.next)
    const received = addDays(failure, rng.int(2, 15))
    const outcome: HistoricalClaim["outcome"] =
      received >= "2026-07-01" && rng.chance(0.5) ? "open" : rng.chance(0.65) ? "approved" : "rejected"
    const list = extraHistory.get(draft) ?? []
    list.push({ failure_date: failure, received_date: received, outcome })
    extraHistory.set(draft, list)
  }

  // Shuffle so planted assets are not recognisable by id, then number everything.
  const ordered = rng.shuffle(drafts)
  const assets: Array<Asset> = []
  const contracts: Array<Contract> = []
  const claimDrafts: Array<Omit<HistoricalClaim, "id">> = []
  const assetByDraft = new Map<Draft, Asset>()
  const contractByDraft = new Map<Draft, Contract>()
  for (const draft of ordered) {
    const asset: Asset = { id: `AST-${pad(assets.length + 1, 4)}`, ...draft.asset }
    assets.push(asset)
    assetByDraft.set(draft, asset)
    if (draft.contract) {
      const contract: Contract = { id: `CON-${pad(contracts.length + 1, 4)}`, asset_id: asset.id, ...draft.contract }
      contracts.push(contract)
      contractByDraft.set(draft, contract)
    }
    for (const h of [...draft.history, ...(extraHistory.get(draft) ?? [])])
      claimDrafts.push({ serial: asset.serial, ...h })
  }
  claimDrafts.sort((a, b) => a.received_date.localeCompare(b.received_date))
  const claims: Array<HistoricalClaim> = claimDrafts.map((c, i) => ({
    id: `CLM-${c.received_date.slice(0, 4)}-${pad(i + 101, 4)}`,
    ...c
  }))

  const claimBindings = new Map<string, ClaimBinding>()
  for (const [id, { draft, binding }] of fixtureDrafts) {
    claimBindings.set(id, {
      ...binding,
      asset: draft ? (assetByDraft.get(draft) ?? null) : null,
      contract: draft ? (contractByDraft.get(draft) ?? null) : null
    })
  }

  // Non-claim documents refer to a customer and one of their appliances.
  const nonClaims = new Map<string, NonClaimBinding>()
  const assetBrandFor: Record<string, BrandId | null> = {
    nameplate_noordwind: "noordwind",
    dataplate_ardenne: "ardenne_thermique",
    wholesaler_invoice: "ardenne_thermique"
  }
  for (const scenario of scenarios) {
    if (scenario.kind !== "non_claim") continue
    const wanted = assetBrandFor[scenario.variant] ?? null
    const candidates = assets.filter(
      (a) =>
        !usedSites.has(a.site_id) &&
        (wanted === null || a.brand === wanted) &&
        customerOf(sites.find((s) => s.id === a.site_id) as Site).language === scenario.fillLanguage
    )
    const asset = rng.pick(
      candidates.length > 0 ? candidates : assets.filter((a) => wanted === null || a.brand === wanted)
    )
    const site = sites.find((s) => s.id === asset.site_id) as Site
    usedSites.add(site.id)
    nonClaims.set(scenario.id, {
      asset,
      site,
      customer: customerOf(site),
      installer: pickInstaller(scenario.fillLanguage)
    })
  }

  return { registry: { customers, sites, installers, assets, contracts, claims }, claims: claimBindings, nonClaims }
}

export const registryDir = `${dataDir}/registry`

const LINE_WIDTH = 120

/**
 * JSON with 2-space indentation, putting arrays of primitives on one line
 * when they fit (the layout the repo's formatter uses).
 */
export const formatJson = (value: unknown, indent = "", prefix = 0, suffix = 0): string => {
  const inner = `${indent}  `
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    if (value.every((v) => v === null || typeof v !== "object")) {
      const inline = `[${value.map((v) => JSON.stringify(v)).join(", ")}]`
      if (indent.length + prefix + inline.length + suffix <= LINE_WIDTH) return inline
    }
    return `[\n${value.map((v, i) => `${inner}${formatJson(v, inner, 0, i < value.length - 1 ? 1 : 0)}`).join(",\n")}\n${indent}]`
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
    if (entries.length === 0) return "{}"
    return `{\n${entries
      .map(([k, v], i) => {
        const key = `${JSON.stringify(k)}: `
        return `${inner}${key}${formatJson(v, inner, key.length, i < entries.length - 1 ? 1 : 0)}`
      })
      .join(",\n")}\n${indent}}`
  }
  return JSON.stringify(value)
}

export const writeRegistry = (registry: Registry, dir: string = registryDir): void => {
  mkdirSync(dir, { recursive: true })
  for (const name of Object.keys(RegistryFiles) as Array<keyof typeof RegistryFiles>) {
    // Validate against the shared schema before writing.
    Schema.decodeUnknownSync(RegistryFiles[name])(registry[name])
    writeFileSync(`${dir}/${name}.json`, `${formatJson(registry[name])}\n`)
  }
}

if (import.meta.main) {
  const { registry } = buildRegistry(loadCatalog())
  writeRegistry(registry)
  console.log(
    `registry: ${registry.customers.length} customers, ${registry.sites.length} sites, ${registry.installers.length} installers, ` +
      `${registry.assets.length} assets, ${registry.contracts.length} contracts, ${registry.claims.length} claims`
  )
}
