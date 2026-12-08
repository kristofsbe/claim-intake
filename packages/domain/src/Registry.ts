/**
 * The asset registry: customers, their sites, installed appliances, service
 * contracts with their visit history, installers and earlier claims. Stored as
 * JSON files in `data/registry/` and seeded into Postgres.
 */
import { Schema } from "effect"
import { BrandId } from "./Catalog.ts"

export const Language = Schema.Literals(["nl", "fr", "en"])
export type Language = typeof Language.Type

/** ISO calendar date, `YYYY-MM-DD`. */
export const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))
export type IsoDate = typeof IsoDate.Type

export const Customer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  phone: Schema.String,
  language: Language
})
export type Customer = typeof Customer.Type

export const Site = Schema.Struct({
  id: Schema.String,
  customer_id: Schema.String,
  street: Schema.String,
  postal_code: Schema.String,
  city: Schema.String
})
export type Site = typeof Site.Type

export const Installer = Schema.Struct({
  id: Schema.String,
  company: Schema.String,
  contact_name: Schema.String,
  vat: Schema.String,
  email: Schema.String,
  phone: Schema.String,
  language: Language
})
export type Installer = typeof Installer.Type

export const Asset = Schema.Struct({
  id: Schema.String,
  serial: Schema.String,
  brand: BrandId,
  model: Schema.String,
  site_id: Schema.String,
  install_date: IsoDate,
  installer_id: Schema.NullOr(Schema.String)
})
export type Asset = typeof Asset.Type

export const Contract = Schema.Struct({
  id: Schema.String,
  asset_id: Schema.String,
  start_date: IsoDate,
  end_date: Schema.NullOr(IsoDate),
  /** Dates of the annual service visits, ascending. */
  service_visits: Schema.Array(IsoDate)
})
export type Contract = typeof Contract.Type

export const HistoricalClaim = Schema.Struct({
  id: Schema.String,
  serial: Schema.String,
  failure_date: IsoDate,
  received_date: IsoDate,
  outcome: Schema.Literals(["approved", "rejected", "open"])
})
export type HistoricalClaim = typeof HistoricalClaim.Type

export interface Registry {
  readonly customers: ReadonlyArray<Customer>
  readonly sites: ReadonlyArray<Site>
  readonly installers: ReadonlyArray<Installer>
  readonly assets: ReadonlyArray<Asset>
  readonly contracts: ReadonlyArray<Contract>
  readonly claims: ReadonlyArray<HistoricalClaim>
}

export const RegistryFiles = {
  customers: Schema.Array(Customer),
  sites: Schema.Array(Site),
  installers: Schema.Array(Installer),
  assets: Schema.Array(Asset),
  contracts: Schema.Array(Contract),
  claims: Schema.Array(HistoricalClaim)
} as const

export const formatSiteAddress = (site: Site) => `${site.street}, ${site.postal_code} ${site.city}`
