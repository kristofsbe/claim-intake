/**
 * Exactly-once email on top of an at-least-once workflow activity.
 *
 * One row per (claim, kind) holds the message with a deterministic
 * Message-ID. The send is recorded before (`attempts`) and after
 * (`sent_at`). If the process dies in between, the next attempt asks the mail
 * provider whether that Message-ID was already accepted instead of sending a
 * second copy.
 */
import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { killAfterSmtpSend } from "../config/TestHooks.ts"
import { type MailError, Mailer } from "./Mailer.ts"
import { fromAddress } from "./Templates.ts"

export interface OutboxMessage {
  readonly claimId: string
  /** e.g. "decision:approved", "info:2", "reminder:review/1" */
  readonly kind: string
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly language: string
}

export type OutboxResult = "sent" | "already_sent" | "confirmed_after_crash"

export const messageIdFor = (claimId: string, kind: string) =>
  `${claimId}.${kind.replace(/[^a-zA-Z0-9.-]/g, "-")}@claim-intake.calora.example`

export class Outbox extends Context.Service<
  Outbox,
  { send(message: OutboxMessage): Effect.Effect<OutboxResult, MailError> }
>()("claim-intake/mail/Outbox") {
  static readonly layer = Layer.effect(
    Outbox,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const mailer = yield* Mailer
      const send = Effect.fn("Outbox.send")(function* (m: OutboxMessage) {
        const messageId = messageIdFor(m.claimId, m.kind)
        yield* sql`
          INSERT INTO outbound_emails (claim_id, kind, message_id, to_address, subject, body, language)
          VALUES (${m.claimId}, ${m.kind}, ${messageId}, ${m.to}, ${m.subject}, ${m.text}, ${m.language})
          ON CONFLICT (claim_id, kind) DO NOTHING`.pipe(Effect.orDie)
        const [row] = yield* sql<{
          sent_at: unknown
          attempts: number
          to_address: string
          subject: string
          body: string
        }>`
          SELECT sent_at, attempts, to_address, subject, body FROM outbound_emails
          WHERE claim_id = ${m.claimId} AND kind = ${m.kind}`.pipe(Effect.orDie)
        if (row!.sent_at !== null) return "already_sent" as const
        if (row!.attempts > 0 && (yield* mailer.wasDelivered(messageId))) {
          yield* sql`UPDATE outbound_emails SET sent_at = now() WHERE message_id = ${messageId}`.pipe(Effect.orDie)
          return "confirmed_after_crash" as const
        }
        // Claim this attempt atomically: if another fiber got here first, it
        // owns the send.
        const claimed = yield* sql<{ attempts: number }>`
          UPDATE outbound_emails SET attempts = attempts + 1
          WHERE message_id = ${messageId} AND sent_at IS NULL AND attempts = ${row!.attempts}
          RETURNING attempts`.pipe(Effect.orDie)
        if (claimed.length === 0) return "already_sent" as const
        yield* mailer.send({
          messageId,
          from: fromAddress,
          to: row!.to_address,
          subject: row!.subject,
          text: row!.body
        })
        yield* killAfterSmtpSend(m.kind)
        yield* sql`UPDATE outbound_emails SET sent_at = now() WHERE message_id = ${messageId}`.pipe(Effect.orDie)
        return "sent" as const
      })
      return Outbox.of({ send })
    })
  )
}
