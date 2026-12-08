/**
 * "Play demo": uploads the documents tagged `demo` in the generated dataset a
 * few seconds apart, so a reminder, an escalation and a four-eyes approval all
 * happen within a couple of minutes (with DEMO_MODE timers).
 */

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { ActionNotAllowed, DocumentsMeta } from "@claim-intake/domain"
import { Context, Effect, FiberSet, Layer, Schema } from "effect"
import { ClaimService } from "../claims/ClaimService.ts"
import { AppConfig } from "../config/AppConfig.ts"

const TruthTags = Schema.Struct({ tags: Schema.Array(Schema.String), mediaType: Schema.String })

export class DemoPlayer extends Context.Service<
  DemoPlayer,
  { readonly play: Effect.Effect<{ readonly queued: number }, ActionNotAllowed> }
>()("claim-intake/demo/DemoPlayer") {
  static readonly layer = Layer.effect(
    DemoPlayer,
    Effect.gen(function* () {
      const config = yield* AppConfig
      const claims = yield* ClaimService
      const fibers = yield* FiberSet.make()
      const docsDir = join(config.dataDir, "documents")

      const pick = Effect.promise(async () => {
        const meta = Schema.decodeUnknownSync(DocumentsMeta)(
          JSON.parse(await readFile(join(docsDir, "meta.json"), "utf8"))
        )
        const docs = await Promise.all(
          meta.documents.map(async (d) => ({
            ...d,
            truth: Schema.decodeUnknownSync(TruthTags)(JSON.parse(await readFile(join(docsDir, d.truth), "utf8")))
          }))
        )
        const demo = docs.filter((d) => d.truth.tags.includes("demo"))
        return (demo.length > 0 ? demo : docs.filter((d) => d.smoke)).slice(0, 8)
      })

      const play = Effect.gen(function* () {
        if (!config.demoMode)
          return yield* new ActionNotAllowed({ message: "Play demo is only available in demo mode." })
        const docs = yield* pick
        const run = Effect.forEach(
          docs,
          (d, i) =>
            Effect.gen(function* () {
              if (i > 0) yield* Effect.sleep("4 seconds")
              const bytes = yield* Effect.promise(() => readFile(join(docsDir, d.file)).then((b) => new Uint8Array(b)))
              yield* claims.upload({ name: d.file, bytes, contentType: d.truth.mediaType }).pipe(Effect.ignore)
            }),
          { discard: true }
        )
        yield* FiberSet.run(fibers, run)
        return { queued: docs.length }
      })
      return DemoPlayer.of({ play })
    })
  )
}
