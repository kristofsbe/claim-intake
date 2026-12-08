import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { clockSubscription } from "./Clock.ts"
import { countdown, deadlineLead } from "./format.ts"
import { Icon } from "./Icon.ts"

const DeadlineKind = Schema.Literals(["reminder", "escalation", "stale"])

const CountdownMessage = UiSchema.TaggedEnum({ Ticked: { now: Schema.Number } })

/**
 * A live countdown to the next reminder, escalation or stale deadline. Its own
 * one-second clock re-renders only this element, not the page around it.
 *
 * With `since` (when the wait started) it also draws how much of the wait has
 * passed, as a thin bar.
 */
export const Countdown = Html.component({
  name: "Countdown",
  props: Schema.Struct({
    deadline: Schema.String,
    kind: DeadlineKind,
    since: Schema.optional(Schema.NullOr(Schema.String)),
    variant: Schema.optional(Schema.Literals(["chip", "bar"]))
  }),
  model: Schema.Struct({ now: Schema.Number }),
  message: CountdownMessage,
  restore: () => ({ now: 0 })
}).make({
  init: () => ({ now: 0 }),
  update: { Ticked: ($, { now }) => $.evolve({ now }) },
  subscriptions: () => [clockSubscription((now) => CountdownMessage.Ticked({ now }), "1 second")],
  view: (h, { now }) => {
    const { deadline, kind, since, variant } = h.props
    const end = Date.parse(deadline)
    const left = end - now
    const overdue = now !== 0 && left <= 0
    const start = since == null ? null : Date.parse(since)
    const progress =
      start === null || now === 0 || end <= start ? null : Math.min(1, Math.max(0, (now - start) / (end - start)))
    return h.span
      .class("countdown", `countdown-${variant ?? "chip"}`, `deadline-${kind}`, overdue && "is-overdue")
      .attrs({ "data-testid": "countdown", title: `${kind} at ${new Date(end).toLocaleString("en-GB")}` })
      .children(
        Icon(h, kind === "reminder" ? "bell" : kind === "escalation" ? "escalate" : "snooze"),
        h.span
          .class("countdown-text")
          .children(
            deadlineLead(kind, overdue),
            !overdue && " ",
            !overdue && h.strong.class("countdown-value").children(now === 0 ? "…" : countdown(left))
          ),
        variant === "bar" &&
          progress !== null &&
          h.span
            .class("countdown-track")
            .attr("aria-hidden", "true")
            .children(h.span.class("countdown-fill").style({ width: `${(progress * 100).toFixed(1)}%` }))
      )
  }
})
