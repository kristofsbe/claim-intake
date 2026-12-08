import { Clock, Effect, Schedule, Stream } from "effect"
import { Subscription } from "effect/ui"

/**
 * A Subscription that sends the current time now and then every `every`.
 * Views read `model.now` instead of calling `Date.now()`, so they stay pure
 * and tests can drive the clock with `TestClock`.
 */
export const clockSubscription = <M>(toMessage: (now: number) => M, every: "1 second" | "15 seconds" = "15 seconds") =>
  Subscription.make(
    "clock",
    Stream.fromEffectSchedule(Effect.map(Clock.currentTimeMillis, toMessage), Schedule.spaced(every))
  )
