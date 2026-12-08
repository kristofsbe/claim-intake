import { randomBytes } from "node:crypto"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { ClaimRepo } from "../../src/claims/ClaimRepo.ts"
import { TestDb } from "../support/TestDb.ts"

layer(ClaimRepo.layer.pipe(Layer.provideMerge(TestDb)))("ClaimRepo", (it) => {
  it.effect("is idempotent on the file hash", () =>
    Effect.gen(function* () {
      const repo = yield* ClaimRepo
      const sha256 = randomBytes(32).toString("hex")
      const a = yield* repo.insert({ sha256, fileName: "a.pdf", mediaType: "application/pdf", storagePath: "/x" })
      const b = yield* repo.insert({ sha256, fileName: "b.pdf", mediaType: "application/pdf", storagePath: "/x" })
      assert.isFalse(a.duplicate)
      assert.isTrue(b.duplicate)
      assert.strictEqual(a.id, b.id)
    })
  )

  it.effect("patches JSON columns and dedupes timeline events", () =>
    Effect.gen(function* () {
      const repo = yield* ClaimRepo
      const { id } = yield* repo.insert({
        sha256: randomBytes(32).toString("hex"),
        fileName: "c.pdf",
        mediaType: "application/pdf",
        storagePath: "/x"
      })
      yield* repo.patch(id, {
        state: "waiting_review",
        rules: [{ rule: "R1", status: "pass", message: "ok", fields: ["serialNumber"] }],
        waiting_since: new Date("2026-12-08T03:00:00Z").toISOString(),
        assignee: "hanne"
      })
      yield* repo.addEvent(id, { kind: "reminder_sent", title: "Reminder", dedupeKey: `${id}:remind:1` })
      yield* repo.addEvent(id, { kind: "reminder_sent", title: "Reminder", dedupeKey: `${id}:remind:1` })
      const detail = (yield* repo.detail(id, "http://lf"))!
      assert.strictEqual(detail.summary.state, "waiting_review")
      assert.strictEqual(detail.summary.assignee, "hanne")
      assert.strictEqual(detail.summary.waitingSince, "2026-12-08T03:00:00.000Z")
      assert.strictEqual(detail.rules[0]?.rule, "R1")
      assert.strictEqual(detail.timeline.length, 1)
      const list = yield* repo.list("waiting_review")
      assert.isTrue(list.some((c) => c.id === id))
    })
  )
})
