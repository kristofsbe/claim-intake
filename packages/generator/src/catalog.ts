/** Loads the shared brand/model/parts catalogue from `data/`. */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  type Brand,
  type BrandId,
  BrandsFile,
  type Catalog,
  type Model,
  ModelsFile,
  type Part,
  PartsFile
} from "@claim-intake/domain/Catalog"
import { Schema } from "effect"

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))
export const dataDir = `${repoRoot}data`

const readJson = (file: string): unknown => JSON.parse(readFileSync(`${dataDir}/${file}`, "utf8"))

export const loadCatalog = (): Catalog => ({
  brands: Schema.decodeUnknownSync(BrandsFile)(readJson("brands.json")).brands,
  models: Schema.decodeUnknownSync(ModelsFile)(readJson("models.json")).models,
  parts: Schema.decodeUnknownSync(PartsFile)(readJson("parts.json")).parts
})

export const brandById = (catalog: Catalog, id: BrandId): Brand => {
  const brand = catalog.brands.find((b) => b.id === id)
  if (!brand) throw new Error(`unknown brand ${id}`)
  return brand
}

export const modelByCode = (catalog: Catalog, code: string): Model => {
  const model = catalog.models.find((m) => m.code === code)
  if (!model) throw new Error(`unknown model ${code}`)
  return model
}

export const partByNumber = (catalog: Catalog, partNumber: string): Part => {
  const part = catalog.parts.find((p) => p.part_number === partNumber)
  if (!part) throw new Error(`unknown part ${partNumber}`)
  return part
}
