/**
 * Outbound email over plain SMTP (Mailpit in dev). A tiny client: the demo
 * needs no TLS or auth, and keeping it in-house keeps the failure modes typed.
 */

import { createConnection } from "node:net"
import { Context, Effect, Layer, Schema } from "effect"
import { AppConfig } from "../config/AppConfig.ts"

export class MailError extends Schema.TaggedError<MailError>()("MailError", {
  message: Schema.String
}) {}

export interface Email {
  readonly messageId: string
  readonly from: string
  readonly to: string
  readonly subject: string
  readonly text: string
}

const encodeHeader = (s: string) =>
  /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`

export const renderMessage = (mail: Email) =>
  [
    `Message-ID: <${mail.messageId}>`,
    `From: ${mail.from}`,
    `To: ${mail.to}`,
    `Subject: ${encodeHeader(mail.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(mail.text, "utf8")
      .toString("base64")
      .replace(/.{1,76}/g, "$&\r\n")
  ].join("\r\n")

const smtpSend = (host: string, port: number, mail: Email) =>
  new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host, port })
    socket.setTimeout(10_000)
    const steps = [
      { expect: "220", send: "EHLO claim-intake.local" },
      { expect: "250", send: `MAIL FROM:<${mail.from.replace(/.*</, "").replace(/>.*/, "")}>` },
      { expect: "250", send: `RCPT TO:<${mail.to.replace(/.*</, "").replace(/>.*/, "")}>` },
      { expect: "250", send: "DATA" },
      { expect: "354", send: `${renderMessage(mail).replace(/^\./gm, "..")}\r\n.` },
      { expect: "250", send: "QUIT" }
    ]
    let buffer = ""
    let i = 0
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      // Wait for a complete final reply line ("250 ..." not "250-...").
      const lines = buffer.split("\r\n").filter(Boolean)
      const last = lines[lines.length - 1]
      if (!buffer.endsWith("\r\n") || last === undefined || last[3] === "-") return
      buffer = ""
      const step = steps[i]
      if (step === undefined) {
        socket.end()
        return resolve()
      }
      if (!last.startsWith(step.expect)) {
        socket.destroy()
        return reject(new Error(`SMTP: expected ${step.expect}, got ${last}`))
      }
      socket.write(`${step.send}\r\n`)
      i++
    })
    socket.on("timeout", () => {
      socket.destroy()
      reject(new Error("SMTP timeout"))
    })
    socket.on("error", reject)
    socket.on("close", () => (i >= steps.length ? resolve() : reject(new Error("SMTP connection closed early"))))
  })

export class Mailer extends Context.Service<
  Mailer,
  {
    send(mail: Email): Effect.Effect<void, MailError>
    /** Asks the mail provider whether a message with this id was already accepted. */
    wasDelivered(messageId: string): Effect.Effect<boolean, MailError>
  }
>()("claim-intake/mail/Mailer") {
  static readonly layer = Layer.effect(
    Mailer,
    Effect.gen(function* () {
      const config = yield* AppConfig
      return Mailer.of({
        send: (mail) =>
          Effect.tryPromise({
            try: () => smtpSend(config.smtpHost, config.smtpPort, mail),
            catch: (e) => new MailError({ message: e instanceof Error ? e.message : String(e) })
          }).pipe(Effect.withSpan("Mailer.send", { attributes: { "mail.to": mail.to, "mail.subject": mail.subject } })),
        wasDelivered: (messageId) =>
          Effect.tryPromise({
            try: async () => {
              const url = `${config.mailpitApiUrl}/api/v1/search?query=${encodeURIComponent(`message-id:"${messageId}"`)}`
              const res = await fetch(url)
              if (!res.ok) throw new Error(`Mailpit search ${res.status}`)
              const body = (await res.json()) as { messages_count?: number; total?: number }
              return (body.messages_count ?? 0) > 0
            },
            catch: (e) => new MailError({ message: e instanceof Error ? e.message : String(e) })
          })
      })
    })
  )

  /** In-memory mailer for tests: records what was sent. */
  static readonly layerMemory = (sent: Array<Email>) =>
    Layer.succeed(Mailer)(
      Mailer.of({
        send: (mail) => Effect.sync(() => void sent.push(mail)),
        wasDelivered: (id) => Effect.sync(() => sent.some((m) => m.messageId === id))
      })
    )
}
