import {
  type ClaimState,
  ClaimState as ClaimStateSchema,
  type ClaimSummary,
  displayName,
  isDecisionState
} from "@claim-intake/domain"
import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ClaimsClient } from "../ClaimsClient.ts"
import { ListClaims } from "../claims/ListClaims.ts"
import { clockSubscription } from "../components/Clock.ts"
import {
  deadlineLabel,
  decisionLabels,
  isProcessing,
  money,
  stateLabels,
  stateTone,
  when,
  workflowLabel
} from "../components/format.ts"
import { Icon } from "../components/Icon.ts"
import { ConnectionLost, withPrevious } from "../components/Stale.ts"
import { AppRoute } from "../routes.ts"

const ClaimsRoute = AppRoute.subset(["Claims"])

const filters: ReadonlyArray<ClaimState | "all"> = [
  "all",
  "waiting_triage",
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
    const selected: ClaimState | "all" = h.props.route.search.state ?? "all"
    // Any `?state=` the URL carries shows in the picker, even one not offered by default.
    const options: ReadonlyArray<ClaimState | "all"> = filters.includes(selected) ? filters : [...filters, selected]
    const { result, stale } = withPrevious(h.queries.claims)
    const row = (s: ClaimSummary) => {
      const deadline = isDecisionState(s.state) ? deadlineLabel(s, model.now) : null
      return h.tr
        .key(s.id)
        .class("row", isDecisionState(s.state) && "row-actionable", s.state === "closed" && "row-closed")
        .attr("data-state", s.state)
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
              .class("state", `state-${stateTone(s)}`)
              .children(
                h.span.class("dot", `tone-${stateTone(s)}`, isProcessing(s.state) && "pulse"),
                h.span.class("state-label").children(workflowLabel(s, model.now))
              ),
            h.div
              .class("chips")
              .children(
                s.state === "waiting_second_approval" &&
                  h.span.class("chip", "chip-info").children(Icon(h, "shield"), "four-eyes"),
                s.flags.reminded && h.span.class("chip", "chip-warn").children("reminded"),
                s.flags.escalated && h.span.class("chip", "chip-bad").children("escalated"),
                s.flags.stale && h.span.class("chip", "chip-muted").children("stale"),
                deadline !== null && h.span.class("deadline").children(Icon(h, "clock"), deadline)
              )
          ),
          h.td(
            s.assignee === null || s.state === "closed"
              ? h.span.class("muted").children("—")
              : h.span
                  .class("assignee")
                  .children(
                    h.span.class("avatar", `avatar-${s.assignee}`).children(displayName(s.assignee).slice(0, 1)),
                    displayName(s.assignee)
                  )
          )
        )
    }

    return h.section.class("page").children(
      h.div.class("page-head").children(
        h.div(
          h.h1("Claims"),
          h.p.class("muted").children("Warranty claims received by email and upload, newest first.")
        ),
        h.div.class("page-actions").children(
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
                options.map((f) =>
                  h.option
                    .key(f)
                    .attr("value", f)
                    .children(f === "all" ? "All states" : stateLabels[f])
                )
              )
          ),
          h.a
            .class("button", "button-primary")
            .attr("href", AppRoute.Upload.href())
            .children(Icon(h, "upload"), "Upload")
        )
      ),
      stale && ConnectionLost(h),
      AsyncResult.match(result, {
        onInitial: () => h.div.class("card", "empty").children("Loading claims…"),
        onFailure: () =>
          h.div
            .class("card", "empty", "error")
            .attr("role", "alert")
            .children("The claims couldn't be loaded. Is the API running?"),
        onSuccess: ({ value, waiting }) => {
          const needsAction = value.filter((s) => isDecisionState(s.state)).length
          const running = value.filter((s) => isProcessing(s.state)).length
          return h.div
            .class("card", "table-card")
            .attr("aria-busy", `${waiting}`)
            .children(
              h.div.class("table-meta").children(
                h.span(
                  `${value.length} claim${value.length === 1 ? "" : "s"}`,
                  needsAction > 0 && ` · ${needsAction} waiting for a person`,
                  running > 0 && ` · ${running} in progress`
                ),
                stale
                  ? h.span
                      .class("live")
                      .attr("title", "The last refresh failed; retrying")
                      .children(h.span.class("dot", "tone-warn", "pulse"), "Retrying")
                  : h.span
                      .class("live")
                      .attr("title", "The list refreshes every few seconds")
                      .children(h.span.class("dot", "tone-ok", "pulse"), "Live")
              ),
              value.length === 0
                ? h.div
                    .class("empty")
                    .children(
                      h.p(selected === "all" ? "No claims yet." : "No claims in this state."),
                      h.a.attr("href", AppRoute.Upload.href()).children("Upload a document")
                    )
                : h.div
                    .class("table-scroll")
                    .children(
                      h.table
                        .class("claims")
                        .children(
                          h.thead(
                            h.tr(
                              h.th.attr("scope", "col").children("Received"),
                              h.th.attr("scope", "col").children("Claimant"),
                              h.th.attr("scope", "col").children("Appliance"),
                              h.th.class("num").attr("scope", "col").children("Amount"),
                              h.th.attr("scope", "col").children("Decision"),
                              h.th.attr("scope", "col").children("Workflow"),
                              h.th.attr("scope", "col").children("Assignee")
                            )
                          ),
                          h.tbody(value.map(row))
                        )
                    )
            )
        }
      })
    )
  }
})

export const ClaimsIndex = ClaimsIndexNoDeps.pipe(
  Component.provide(ListClaims.layer.pipe(Layer.provide(ClaimsClient.layer)))
)
