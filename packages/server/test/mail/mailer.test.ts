import { randomUUID } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AppConfig } from "../../src/config/AppConfig.ts"
import { Mailer } from "../../src/mail/Mailer.ts"

const live = Mailer.layer.pipe(Layer.provide(AppConfig.test()))

describe("Mailer (Mailpit)", () => {
  it.effect("sends through SMTP and finds the message by Message-ID", () =>
    Effect.gen(function* () {
      const mailer = yield* Mailer
      const messageId = `${randomUUID()}@claim-intake.test`
      assert.isFalse(yield* mailer.wasDelivered(messageId))
      yield* mailer.send({
        messageId,
        from: "Calora Claims <claims@calora.example>",
        to: "Test <test@example.test>",
        subject: "Uw garantieclaim is goedgekeurd — test é",
        text: "Hallo,\n.\nline starting with a dot\n"
      })
      assert.isTrue(yield* mailer.wasDelivered(messageId))
    }).pipe(Effect.provide(live))
  )
})
