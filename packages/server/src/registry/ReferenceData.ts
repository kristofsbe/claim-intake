/**
 * Reference data the rules need: the brand/model/parts catalogue (static JSON)
 * and the asset registry (seeded into Postgres from data/registry).
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  BrandsFile,
  type Catalog,
  ModelsFile,
  type OtherClaim,
  PartsFile,
  type Registry,
  RegistryFiles
} from "@claim-intake/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { AppConfig } from "../config/AppConfig.ts"

export const loadCatalog = (dataDir: string): Catalog => {
  const read = (name: string): unknown => JSON.parse(readFileSync(join(dataDir, name), "utf8"))
  return {
    brands: Schema.decodeUnknownSync(BrandsFile)(read("brands.json")).brands,
    models: Schema.decodeUnknownSync(ModelsFile)(read("models.json")).models,
    parts: Schema.decodeUnknownSync(PartsFile)(read("parts.json")).parts
  }
}

export const loadRegistryFiles = (dataDir: string): Registry => {
  const read = <K extends keyof typeof RegistryFiles>(name: K) =>
    Schema.decodeUnknownSync(RegistryFiles[name])(
      JSON.parse(readFileSync(join(dataDir, "registry", `${name}.json`), "utf8"))
    ) as Registry[K]
  return {
    customers: read("customers"),
    sites: read("sites"),
    installers: read("installers"),
    assets: read("assets"),
    contracts: read("contracts"),
    claims: read("claims")
  }
}

export class ReferenceData extends Context.Service<
  ReferenceData,
  {
    readonly catalog: Catalog
    readonly registry: Effect.Effect<Registry>
    /** Historical claims plus claims received before `excludeClaimId` (the later claim is the duplicate). */
    otherClaims(excludeClaimId: string | null): Effect.Effect<ReadonlyArray<OtherClaim>>
  }
>()("claim-intake/registry/ReferenceData") {
  /** Registry read from Postgres; claims in the system count for duplicates. */
  static readonly layer = Layer.effect(
    ReferenceData,
    Effect.gen(function* () {
      const { dataDir } = yield* AppConfig
      const sql = yield* SqlClient.SqlClient
      const catalog = loadCatalog(dataDir)
      const registry = Effect.gen(function* () {
        const customers = yield* sql<
          Registry["customers"][number]
        >`SELECT id, name, email, phone, language FROM registry_customers`
        const sites = yield* sql<
          Registry["sites"][number]
        >`SELECT id, customer_id, street, postal_code, city FROM registry_sites`
        const installers = yield* sql<
          Registry["installers"][number]
        >`SELECT id, company, contact_name, vat, email, phone, language FROM registry_installers`
        const assets = yield* sql<
          Registry["assets"][number]
        >`SELECT id, serial, brand, model, site_id, install_date::text AS install_date, installer_id FROM registry_assets`
        const contracts = yield* sql<{
          id: string
          asset_id: string
          start_date: string
          end_date: string | null
          service_visits: unknown
        }>`
          SELECT id, asset_id, start_date::text AS start_date, end_date::text AS end_date, service_visits FROM registry_contracts`
        const claims = yield* sql<
          Registry["claims"][number]
        >`SELECT id, serial, failure_date::text AS failure_date, received_date::text AS received_date, outcome FROM registry_claims`
        return {
          customers,
          sites,
          installers,
          assets,
          contracts: contracts.map((c) => ({
            ...c,
            service_visits: (typeof c.service_visits === "string"
              ? JSON.parse(c.service_visits)
              : c.service_visits) as ReadonlyArray<string>
          })),
          claims
        } satisfies Registry
      }).pipe(Effect.orDie, Effect.withSpan("ReferenceData.registry"))

      const otherClaims = (excludeClaimId: string | null) =>
        Effect.gen(function* () {
          const historical = yield* sql<{ id: string; serial: string; failure_date: string }>`
            SELECT id, serial, failure_date::text AS failure_date FROM registry_claims`
          const live = yield* sql<{ id: string; serial: string | null; failure_date: string | null }>`
            SELECT id, extraction->'values'->>'serialNumber' AS serial, extraction->'values'->>'failureDate' AS failure_date
            FROM claims WHERE extraction IS NOT NULL AND id <> ${excludeClaimId ?? ""} AND final_outcome IS DISTINCT FROM 'not_a_claim'
              AND received_at < COALESCE((SELECT received_at FROM claims WHERE id = ${excludeClaimId ?? ""}), now())`
          return [
            ...historical.map((h) => ({ id: h.id, serial: h.serial, failureDate: h.failure_date })),
            ...live.flatMap((l) =>
              l.serial !== null && l.failure_date !== null
                ? [{ id: l.id, serial: l.serial, failureDate: l.failure_date }]
                : []
            )
          ]
        }).pipe(Effect.orDie)

      return ReferenceData.of({ catalog, registry, otherClaims })
    })
  )

  /** Everything from the JSON files; used by evals and unit tests. */
  static readonly layerFiles = Layer.effect(
    ReferenceData,
    Effect.gen(function* () {
      const { dataDir } = yield* AppConfig
      const catalog = loadCatalog(dataDir)
      const registry = loadRegistryFiles(dataDir)
      return ReferenceData.of({
        catalog,
        registry: Effect.succeed(registry),
        otherClaims: () =>
          Effect.succeed(registry.claims.map((c) => ({ id: c.id, serial: c.serial, failureDate: c.failure_date })))
      })
    })
  )
}
