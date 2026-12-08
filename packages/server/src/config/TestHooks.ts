/**
 * Crash points for the kill tests (packages/server/test/kill). Unset in
 * normal runs; each is read from the environment at the moment it applies.
 *
 * - TEST_PAUSE_BEFORE_NOTIFY_MS: sleep at the start of the notify step, after
 *   the CRM case is committed, so a test can `kill -9` in between.
 * - TEST_KILL_AFTER_SMTP_SEND=1: SIGKILL the process right after the SMTP
 *   server accepted a decision email but before the outbox recorded it.
 */
import { Effect } from "effect"

export const pauseBeforeNotify = Effect.suspend(() => {
  const ms = Number(process.env.TEST_PAUSE_BEFORE_NOTIFY_MS ?? 0)
  return ms > 0 ? Effect.sleep(ms) : Effect.void
})

export const killAfterSmtpSend = (kind: string) =>
  Effect.sync(() => {
    if (process.env.TEST_KILL_AFTER_SMTP_SEND === "1" && kind.startsWith("decision:"))
      process.kill(process.pid, "SIGKILL")
  })
