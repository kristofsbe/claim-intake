import type { ClaimDetail, TimelineEvent } from "@claim-intake/domain"
import type { Html } from "effect/ui/html"
import { Countdown } from "../../components/Countdown.ts"
import { clock, isWaiting, relative, userNames, when } from "../../components/format.ts"
import { Icon, type IconName } from "../../components/Icon.ts"

const icons: Record<TimelineEvent["kind"], IconName> = {
  received: "inbox",
  step: "cog",
  ai_call: "sparkle",
  rules: "rules",
  decision: "decision",
  wait_started: "hourglass",
  reminder_sent: "bell",
  escalated: "escalate",
  stale: "snooze",
  human_action: "user",
  correction: "pencil",
  crm_case: "briefcase",
  email: "mail",
  closed: "archive",
  error: "error"
}

const kindLabels: Record<TimelineEvent["kind"], string> = {
  received: "Received",
  step: "Step",
  ai_call: "AI call",
  rules: "Rules",
  decision: "Decision",
  wait_started: "Wait",
  reminder_sent: "Reminder",
  escalated: "Escalated",
  stale: "Stale",
  human_action: "Reviewer",
  correction: "Correction",
  crm_case: "CRM",
  email: "Email",
  closed: "Closed",
  error: "Error"
}

const tokens = new Intl.NumberFormat("en-GB")

/**
 * The audit timeline, newest first: an icon per kind, AI calls with model,
 * tokens, latency and cost, relative times (exact time on hover), and, while
 * the claim waits, the next scheduled reminder/escalation with a live
 * countdown at the top.
 */
export const Timeline = <M>(h: Html.H<M>, claim: ClaimDetail, now: number) => {
  const s = claim.summary
  const upcoming = isWaiting(s.state) && s.nextDeadline !== null && s.nextDeadlineKind !== null
  return h.section
    .class("card", "timeline-card")
    .attr("aria-labelledby", "timeline-title")
    .children(
      h.div
        .class("card-head")
        .children(
          h.h2.id("timeline-title").children("Timeline"),
          h.div
            .class("card-head-meta")
            .children(
              h.span.class("cost").attr("title", "Total AI cost for this claim").children(
                Icon(h, "sparkle"),
                `AI cost $${claim.totalCostUsd.toFixed(4)}`
              ),
              claim.traceUrl !== null &&
                h.a
                  .class("trace-link")
                  .attrs({ href: claim.traceUrl, target: "_blank", rel: "noreferrer" })
                  .children("Langfuse trace", Icon(h, "external"))
            )
        ),
      h.ol.class("timeline").children(
        upcoming &&
          h.li
            .key("upcoming")
            .class("event", "event-upcoming")
            .children(
              h.span.class("event-icon").children(Icon(h, "clock")),
              h.div
                .class("event-body")
                .children(
                  h.div.class("event-title").children("Next scheduled step"),
                  Countdown(h, {
                    key: `timeline-${s.nextDeadlineKind}-${s.nextDeadline}`,
                    props: { deadline: s.nextDeadline!, kind: s.nextDeadlineKind!, since: s.waitingSince, variant: "bar" }
                  })
                ),
              h.span.class("event-time").children("scheduled")
            ),
        [...claim.timeline].reverse().map((e) =>
          h.li
            .key(String(e.id))
            .class("event", `event-${e.kind}`)
            .children(
              h.span.class("event-icon").attr("title", kindLabels[e.kind]).children(Icon(h, icons[e.kind])),
              h.div
                .class("event-body")
                .children(
                  h.div
                    .class("event-title")
                    .children(
                      e.title,
                      e.actor !== null &&
                        e.actor !== "system" &&
                        h.span.class("event-actor").children(userNames[e.actor])
                    ),
                  e.detail !== "" && h.div.class("event-detail").children(e.detail),
                  e.ai !== null &&
                    h.div
                      .class("ai")
                      .children(
                        h.span.class("ai-model").children(e.ai.model),
                        h.span(`${tokens.format(e.ai.inputTokens)} in · ${tokens.format(e.ai.outputTokens)} out`),
                        h.span(`${(e.ai.latencyMs / 1000).toFixed(1)} s`),
                        h.span(`$${e.ai.costUsd.toFixed(4)}`),
                        h.span.class("ai-prompt").children(`${e.ai.promptVersion} · ${e.ai.mode}`)
                      )
                ),
              h.time
                .class("event-time")
                .attrs({ datetime: e.at, title: `${when(e.at)} (${clock(e.at)})` })
                .children(relative(e.at, now) || clock(e.at))
            )
        )
      )
    )
}
