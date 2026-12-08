import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  DocumentsMeta,
  type GroundTruth,
  GroundTruth as GroundTruthSchema,
  isClaimDocument
} from "@claim-intake/domain"
import { Schema } from "effect"

export interface DatasetDocument {
  readonly truth: GroundTruth
  readonly path: string
  readonly sha256: string
  readonly smoke: boolean
  readonly isClaim: boolean
  readonly degraded: boolean
}

export const loadDataset = (dataDir: string, subset: "all" | "smoke" = "all"): ReadonlyArray<DatasetDocument> => {
  const dir = join(dataDir, "documents")
  const meta = Schema.decodeUnknownSync(DocumentsMeta)(JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")))
  return meta.documents
    .filter((d) => subset === "all" || d.smoke)
    .map((d) => {
      const truth = Schema.decodeUnknownSync(GroundTruthSchema)(JSON.parse(readFileSync(join(dir, d.truth), "utf8")))
      const path = join(dir, d.file)
      return {
        truth,
        path,
        sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        smoke: d.smoke,
        isClaim: isClaimDocument(truth.documentType),
        degraded: truth.degradation !== null
      }
    })
}
