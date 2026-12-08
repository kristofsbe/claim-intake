/**
 * Ground-truth review API on a temporary copy of the dataset: read endpoints,
 * the LABEL_EDITING gate, edits with stable formatting and a history sidecar,
 * and meta.json flipping only when every document is reviewed.
 */

import { cpSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ClaimsApi } from "@claim-intake/domain"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { AppConfig, repoRoot } from "../../src/config/AppConfig.ts"
import { GroundTruthStore } from "../../src/groundtruth/GroundTruthStore.ts"
import { GroundTruthHandlers } from "../../src/http/Handlers.ts"

const copyDataset = () => {
  const dir = mkdtempSync(join(tmpdir(), "claim-intake-gt-"))
  cpSync(join(repoRoot, "data", "documents"), join(dir, "documents"), { recursive: true })
  return dir
}

const appFor = (dataDir: string, labelEditing: boolean) =>
  Layer.mergeAll(
    GroundTruthHandlers.pipe(
      Layer.provide(GroundTruthStore.layer),
      Layer.provide(AppConfig.test({ dataDir, labelEditing, reportsDir: join(repoRoot, "packages/evals/reports") }))
    ),
    HttpServer.layerServices
  )

const client = HttpApiTest.groups(ClaimsApi, ["groundTruth"])

describe("ground-truth API", () => {
  it.effect("lists 40 documents with review progress and serves details with pages and comparisons", () =>
    Effect.gen(function* () {
      const c = yield* client
      const list = yield* c.groundTruth.list()
      assert.strictEqual(list.total, 40)
      assert.strictEqual(list.reviewed, 0)
      assert.isFalse(list.labelEditing)
      const d = yield* c.groundTruth.get({ params: { id: "doc-003" } })
      assert.strictEqual(d.truth.id, "doc-003")
      assert.strictEqual(d.previous, "doc-002")
      assert.strictEqual(d.next, "doc-004")
      assert.isAbove(d.pages[0]!.width, 500)
      const ocr = d.comparisons.find((x) => x.source === "ocr")
      assert.isDefined(ocr, "the key-free OCR report is offered for comparison")
      assert.isNotNull(ocr!.boxes.serialNumber)
      assert.strictEqual(
        (yield* c.groundTruth.get({ params: { id: "doc-999" } }).pipe(Effect.flip))._tag,
        "GroundTruthNotFound"
      )
    }).pipe(Effect.provide(appFor(copyDataset(), false)))
  )

  it.effect("refuses writes unless LABEL_EDITING is on", () =>
    Effect.gen(function* () {
      const c = yield* client
      const e = yield* c.groundTruth.confirm({ params: { id: "doc-001" } }).pipe(Effect.flip)
      assert.strictEqual(e._tag, "LabelEditingDisabled")
    }).pipe(Effect.provide(appFor(copyDataset(), false)))
  )

  it.effect(
    "saves an edit with stable formatting, records history and keeps meta.json until all are reviewed",
    () => {
      const dir = copyDataset()
      const truthPath = join(dir, "documents", "doc-001.truth.json")
      const metaPath = join(dir, "documents", "meta.json")
      const original = readFileSync(truthPath, "utf8")
      return Effect.gen(function* () {
        const c = yield* client
        const before = yield* c.groundTruth.get({ params: { id: "doc-001" } })
        const t = before.truth
        // Saving without changes is a confirmation and leaves the file byte-identical.
        const same = yield* c.groundTruth.save({
          params: { id: "doc-001" },
          payload: {
            documentType: t.documentType,
            values: t.values,
            expectedRules: t.expectedRules,
            expectedDecision: t.expectedDecision
          }
        })
        assert.isTrue(same.reviewed)
        assert.strictEqual(readFileSync(truthPath, "utf8"), original)
        assert.strictEqual(same.history.at(-1)!.action, "confirm")

        const edited = yield* c.groundTruth.save({
          params: { id: "doc-001" },
          payload: {
            documentType: t.documentType,
            values: { ...t.values!, invoiceNumber: "INV-EDITED-1" },
            expectedRules: t.expectedRules,
            expectedDecision: t.expectedDecision
          }
        })
        const last = edited.history.at(-1)!
        assert.strictEqual(last.action, "edit")
        assert.deepStrictEqual(last.changes, [
          { path: "values.invoiceNumber", before: t.values!.invoiceNumber, after: "INV-EDITED-1" }
        ])
        const written = readFileSync(truthPath, "utf8")
        assert.strictEqual(written, `${JSON.stringify(JSON.parse(written), null, 2)}\n`, "generator formatting kept")
        // Only that one line changed.
        const diff = written.split("\n").filter((l, i) => l !== original.split("\n")[i])
        assert.deepStrictEqual(diff, ['    "invoiceNumber": "INV-EDITED-1"'])
        assert.isFalse(JSON.parse(readFileSync(metaPath, "utf8")).reviewed_by_human)

        // A claim document can't lose its values.
        const bad = yield* c.groundTruth
          .save({
            params: { id: "doc-001" },
            payload: { documentType: "claim_form", values: null, expectedRules: null, expectedDecision: null }
          })
          .pipe(Effect.flip)
        assert.strictEqual(bad._tag, "InvalidGroundTruth")

        // Reviewing every document flips meta.json.
        const list = yield* c.groundTruth.list()
        for (const d of list.documents) if (!d.reviewed) yield* c.groundTruth.confirm({ params: { id: d.id } })
        const after = yield* c.groundTruth.list()
        assert.strictEqual(after.reviewed, 40)
        assert.isTrue(after.allReviewed)
        assert.isTrue(JSON.parse(readFileSync(metaPath, "utf8")).reviewed_by_human)
      }).pipe(Effect.provide(appFor(dir, true)))
    },
    60_000
  )
})
