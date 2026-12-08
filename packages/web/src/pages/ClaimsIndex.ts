import { type ClaimState, ClaimState as ClaimStateSchema, type ClaimSummary } from "@claim-intake/domain"
import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ListClaims } from "../claims/queries/ListClaims.ts"
import { ClaimsClient } from "../claims/services/ClaimsClient.ts"
import { clockSubscription } from "../components/Clock.ts"
import {
  deadlineLabel,
  decisionLabels,
  isProcessing,
  money,
  stateLabels,
  userNames,
  when,
  workflowLabel
} from "../components/format.ts"
import { AppRoute } from "../routes.ts"

const ClaimsRoute = AppRoute.subset(["Claims"])

const filters: ReadonlyArray<ClaimState | "all"> = [
  "all",
  "waiting_review",
  "waiting_second_approval",
  "waiting_info",
  "extracting",
  "closed"
]

export const ClaimsIndexMessage = UiSchema.TaggedEnum({
  SelectedStateFilter: { state: Schema.NullOr(ClaimStateSchema) },
  Ticked: { now: Schema.Number }
})

const stateTone = (s: ClaimSummary) =>
  s.state === "closed"
    ? s.finalOutcome === "approved"
      ? "ok"
      : "muted"
    : s.state === "failed"
      ? "bad"
      : isProcessing(s.state)
        ? "info"
        : "warn"

export const ClaimsIndexNoDeps = Html.component({
  name: "ClaimsIndex",
  props: Schema.Struct({ route: ClaimsRoute }),
  model: Schema.Struct({ now: Schema.Number }),
  message: ClaimsIndexMessage,
  queries: {
    claims: {
      query: ListClaims,
      args: ({ props }) => {
        const state = props.route.search.state
        return { query: state === undefined ? {} : { state } }
      }
    }
  },
  restore: () => ({ now: 0 })
}).make({
  init: () => ({ now: 0 }),
  update: {
    SelectedStateFilter: ($, { state }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { state: state ?? undefined }).pipe(Command.asNoop)),
    Ticked: ($, { now }) => $.evolve({ now })
  },
  subscriptions: () => [clockSubscription((now) => ClaimsIndexMessage.Ticked({ now }))],
  head: () => [Head.title("Claims")],
  view: (h, model) => {
    const selected = h.props.route.search.state ?? "all"
    const row = (s: ClaimSummary) =>
      h.tr
        .key(s.id)
        .class("row", s.state.startsWith("waiting") && "row-actionable")
        .children(
          h.td.class("muted", "nowrap").children(when(s.receivedAt)),
          h.td(
            h.a
              .class("row-link")
              .attr("href", AppRoute.Claim.href({ params: { id: s.id } }))
              .children(s.submitterName ?? h.span.class("muted").children("Unknown submitter")),
            h.div.class("sub").children(s.fileName)
          ),
          h.td(
            s.brand === null ? h.span.class("muted").children("—") : s.brand,
            s.model !== null && h.div.class("sub").children(s.model.replace(`${s.brand ?? ""} `, ""))
          ),
          h.td.class("num").children(money(s.totalAmount)),
          h.td(
            s.decision === null
              ? h.span.class("muted").children("—")
              : h.span.class("badge", `decision-${s.decision}`).children(decisionLabels[s.decision])
          ),
          h.td(
            h.div
              .class("state")
              .children(
                h.span.class("dot", `tone-${stateTone(s)}`, isProcessing(s.state) && "pulse"),
                workflowLabel(s, model.now)
              ),
            h.div
              .class("chips")
              .children(
                s.flags.reminded && h.span.class("chip", "chip-warn").children("reminded"),
                s.flags.escalated && h.span.class("chip", "chip-bad").children("escalated"),
                s.flags.stale && h.span.class("chip", "chip-muted").children("stale"),
                deadlineLabel(s, model.now) !== null && h.span.class("sub").children(deadlineLabel(s, model.now))
              )
          ),
          h.td(
            s.assignee === null
              ? h.span.class("muted").children("—")
              : h.span
                  .class("assignee")
                  .children(h.span.class("avatar").children(userNames[s.assignee].slice(0, 1)), userNames[s.assignee])
          )
        )

    return h.section.class("page").children(
      h.div.class("page-head").children(
        h.div(
          h.h1("Claims"),
          h.p.class("muted").children("Warranty claims received by email and upload, newest first.")
        ),
        h.label.class("filter").children(
          h.span.class("filter-label").children("State"),
          h.select
            .attr("aria-label", "Filter by state")
            .value(selected)
            .on("change", ({ value }) =>
              ClaimsIndexMessage.SelectedStateFilter({
                state: Schema.is(ClaimStateSchema)(value) ? value : null
              })
            )
            .children(
              filters.map((f) => h.option.attr("value", f).children(f === "all" ? "All states" : stateLabels[f]))
            )
        )
      ),
      AsyncResult.match(h.queries.claims, {
        onInitial: () => h.div.class("card", "empty").children("Loading claims…"),
        onFailure: () =>
          h.div
            .class("card", "empty", "error")
            .attr("role", "alert")
            .children("The claims couldn't be loaded. Is the API running?"),
        onSuccess: ({ value, waiting }) =>
          h.div
            .class("card", "table-card")
            .attr("aria-busy", `${waiting}`)
            .children(
              h.div
                .class("table-meta")
                .children(
                  h.span(`${value.length} claim${value.length === 1 ? "" : "s"}`),
                  h.span.class("live").children(h.span.class("dot", "tone-ok", "pulse"), "Live")
                ),
              value.length === 0
                ? h.p.class("empty").children("No claims in this state.")
                : h.table
                    .class("claims")
                    .children(
                      h.thead(
                        h.tr(
                          h.th("Received"),
                          h.th("Claimant"),
                          h.th("Appliance"),
                          h.th.class("num").children("Amount"),
                          h.th("Decision"),
                          h.th("Workflow"),
                          h.th("Assignee")
                        )
                      ),
                      h.tbody(value.map(row))
                    )
            )
      })
    )
  }
})

export const ClaimsIndex = ClaimsIndexNoDeps.pipe(
  Component.provide(ListClaims.layer.pipe(Layer.provide(ClaimsClient.layer)))
)
