/**
 * The rules engine and the dataset agree: on the ground-truth values of every
 * claim document, R1–R7 give the expected results and `decide` (with fully
 * confident extraction) the expected decision. The expectations were written
 * by hand per scenario in the generator and cross-checked there by an
 * independent re-implementation, so this guards both against drift.
 */

import { join } from "node:path"
import { decide, defaultPolicy, evaluateRules, fieldPaths, getFieldValue } from "@claim-intake/domain"
import { repoRoot } from "@claim-intake/server/config/AppConfig"
import { loadCatalog, loadRegistryFiles } from "@claim-intake/server/registry/ReferenceData"
import { describe, expect, it } from "@effect/vitest"
import { loadDataset } from "../src/Dataset.ts"

const dataDir = join(repoRoot, "data")
const catalog = loadCatalog(dataDir)
const registry = loadRegistryFiles(dataDir)
const otherClaims = registry.claims.map((c) => ({ id: c.id, serial: c.serial, failureDate: c.failure_date }))
const claims = loadDataset(dataDir).filter((d) => d.truth.values !== null)

describe("ground truth vs rules engine", () => {
  it.each(claims.map((d) => [d.truth.id, d] as const))("%s", (_, doc) => {
    const values = doc.truth.values!
    const rules = evaluateRules(values, { catalog, registry, receivedDate: doc.truth.receivedDate, otherClaims })
    const actual = Object.fromEntries(rules.map((r) => [r.rule, r.status]))
    expect(actual, rules.map((r) => `${r.rule} ${r.status}: ${r.message}`).join("\n")).toEqual(doc.truth.expectedRules)
    const evidence = Object.fromEntries(
      fieldPaths(values)
        .filter((p) => getFieldValue(values, p) !== null)
        .map((p) => [p, { confidence: 1, source: null }])
    )
    const decision = decide({ values, evidence, rules, documentConfidence: 1, policy: defaultPolicy })
    expect(decision.outcome).toBe(doc.truth.expectedDecision)
  })
})
