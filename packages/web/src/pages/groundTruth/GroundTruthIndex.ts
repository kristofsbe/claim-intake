import { DocumentType as DocumentTypeSchema, type GroundTruthSummary } from "@claim-intake/domain"
import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ListGroundTruth } from "../../claims/queries/ListGroundTruth.ts"
import { ClaimsClient } from "../../claims/services/ClaimsClient.ts"
import { decisionLabels, when } from "../../components/format.ts"
import { Icon } from "../../components/Icon.ts"
import { ConnectionLost, withPrevious } from "../../components/Stale.ts"
import { AppRoute } from "../../routes.ts"
import { documentTypeLabels, documentTypes, languageLabel, layoutLabels } from "./labels.ts"

const GroundTruthRoute = AppRoute.subset(["GroundTruth"])

export const GroundTruthIndexMessage = UiSchema.TaggedEnum({
  ToggledUnreviewedOnly: { checked: Schema.Boolean },
  SelectedType: { type: Schema.NullOr(DocumentTypeSchema) },
  SelectedDegraded: { degraded: Schema.NullOr(Schema.Literals(["yes", "no"])) }
})

/** The dataset documents and how far the human review has come. */
export const GroundTruthIndexNoDeps = Html.component({
  name: "GroundTruthIndex",
  props: Schema.Struct({ route: GroundTruthRoute }),
  model: Schema.Null,
  message: GroundTruthIndexMessage,
  queries: { list: { query: ListGroundTruth, args: () => ({}) } }
}).make({
  init: () => null,
  update: {
    ToggledUnreviewedOnly: ($, { checked }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, { status: checked ? "unreviewed" : undefined }).pipe(Command.asNoop)
      ),
    SelectedType: ($, { type }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { type: type ?? undefined }).pipe(Command.asNoop)),
    SelectedDegraded: ($, { degraded }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { degraded: degraded ?? undefined }).pipe(Command.asNoop))
  },
  head: () => [Head.title("Ground truth")],
  view: (h) => {
    const search = h.props.route.search
    const { result, stale } = withPrevious(h.queries.list)
    const keep = (d: GroundTruthSummary) =>
      (search.status === undefined || d.reviewed === (search.status === "reviewed")) &&
      (search.type === undefined || d.documentType === search.type) &&
      (search.degraded === undefined || d.degraded === (search.degraded === "yes"))
    const filtered = search.status !== undefined || search.type !== undefined || search.degraded !== undefined

    const row = (d: GroundTruthSummary) =>
      h.tr
        .key(d.id)
        .class("row", d.reviewed && "row-reviewed")
        .attrs({ "data-id": d.id, "data-reviewed": `${d.reviewed}` })
        .children(
          h.td(
            h.a
              .class("row-link", "mono")
              .attr("href", AppRoute.GroundTruthDocument.href({ params: { id: d.id } }))
              .children(d.id),
            h.div.class("sub").children(`${d.file}${d.pages > 1 ? ` · ${d.pages} pages` : ""}`)
          ),
          h.td(documentTypeLabels[d.documentType]),
          h.td(layoutLabels[d.layout]),
          h.td.class("nowrap").children(languageLabel(d.templateLanguage, d.fillLanguage)),
          h.td(
            h.div
              .class("chips", "chips-inline")
              .children(
                d.degraded
                  ? h.span.class("chip", "chip-warn").children("degraded")
                  : h.span.class("muted").children("no"),
                d.handwritten && h.span.class("chip", "chip-muted").children("handwritten")
              )
          ),
          h.td(
            d.expectedDecision === null
              ? h.span.class("muted").children("Not a claim")
              : h.span.class("badge", `decision-${d.expectedDecision}`).children(decisionLabels[d.expectedDecision])
          ),
          h.td(
            d.reviewed
              ? h.span
                  .class("review-mark", "is-reviewed")
                  .attrs({
                    "data-testid": "reviewed-mark",
                    title: d.reviewedAt === null ? "Reviewed" : `Reviewed ${when(d.reviewedAt)}`
                  })
                  .children(Icon(h, "check"), h.span.class("visually-hidden").children("Reviewed"))
              : h.span
                  .class("review-mark")
                  .attrs({ "data-testid": "unreviewed-mark", title: "Not reviewed yet" })
                  .children(Icon(h, "x"), h.span.class("visually-hidden").children("Not reviewed"))
          )
        )

    return h.section.class("page").children(
      h.div.class("page-head").children(
        h.div(
          h.h1("Ground truth"),
          h.p
            .class("muted")
            .children(
              "The labelled dataset the evals score against. Check each document's values, boxes, rules and decision."
            )
        ),
        h.div.class("page-actions").children(
          h.label.class("filter", "filter-check").children(
            h.input
              .attrs({ type: "checkbox", "data-testid": "unreviewed-only" })
              .checked(search.status === "unreviewed")
              .on("change", ({ checked }) => GroundTruthIndexMessage.ToggledUnreviewedOnly({ checked })),
            h.span("Unreviewed only")
          ),
          h.label.class("filter").children(
            h.span.class("filter-label").children("Type"),
            h.select
              .attr("aria-label", "Filter by document type")
              .value(search.type ?? "all")
              .on("change", ({ value }) =>
                GroundTruthIndexMessage.SelectedType({ type: Schema.is(DocumentTypeSchema)(value) ? value : null })
              )
              .children(
                h.option.attr("value", "all").children("All types"),
                documentTypes.map((t) => h.option.key(t).attr("value", t).children(documentTypeLabels[t]))
              )
          ),
          h.label.class("filter").children(
            h.span.class("filter-label").children("Degraded"),
            h.select
              .attr("aria-label", "Filter by degradation")
              .value(search.degraded ?? "all")
              .on("change", ({ value }) =>
                GroundTruthIndexMessage.SelectedDegraded({ degraded: value === "yes" || value === "no" ? value : null })
              )
              .children(
                h.option.attr("value", "all").children("All"),
                h.option.attr("value", "yes").children("Degraded"),
                h.option.attr("value", "no").children("Clean")
              )
          )
        )
      ),
      stale && ConnectionLost(h),
      AsyncResult.match(result, {
        onInitial: () => h.div.class("card", "empty").children("Loading the dataset…"),
        onFailure: () =>
          h.div
            .class("card", "empty", "error")
            .attr("role", "alert")
            .children("The dataset couldn't be loaded. Is the API running?"),
        onSuccess: ({ value }) => {
          const rows = value.documents.filter(keep)
          const share = value.total === 0 ? 0 : value.reviewed / value.total
          return [
            !value.labelEditing &&
              h.div
                .class("banner", "banner-quiet")
                .attrs({ role: "note", "data-testid": "read-only" })
                .children(Icon(h, "info"), h.span("Read-only. Start with ", h.code("pnpm label"), " to edit.")),
            h.div
              .class("card", "gt-progress")
              .attr("data-testid", "gt-progress")
              .children(
                h.div
                  .class("gt-progress-text")
                  .children(
                    h.strong.attr("data-testid", "progress").children(`${value.reviewed} / ${value.total} reviewed`),
                    value.allReviewed
                      ? h.span
                          .class("chip", "chip-ok")
                          .attr("data-testid", "all-reviewed")
                          .children(
                            Icon(h, "check"),
                            "Every document reviewed: the dataset is marked reviewed_by_human"
                          )
                      : h.span
                          .class("muted")
                          .children(
                            `${value.total - value.reviewed} to go. Open one and use j / k to move, c to confirm.`
                          )
                  ),
                h.div
                  .class("bar", "gt-bar")
                  .attrs({
                    role: "progressbar",
                    "aria-label": "Reviewed",
                    "aria-valuemin": "0",
                    "aria-valuemax": String(value.total),
                    "aria-valuenow": String(value.reviewed)
                  })
                  .children(h.span.class("bar-fill").style({ width: `${(share * 100).toFixed(1)}%` }))
              ),
            h.div
              .class("card", "table-card")
              .children(
                h.div
                  .class("table-meta")
                  .children(
                    h.span(
                      filtered
                        ? `${rows.length} of ${value.total} documents`
                        : `${value.total} document${value.total === 1 ? "" : "s"}`
                    )
                  ),
                rows.length === 0
                  ? h.div.class("empty").children(h.p("No documents match these filters."))
                  : h.div
                      .class("table-scroll")
                      .children(
                        h.table
                          .class("claims", "gt-table")
                          .children(
                            h.thead(
                              h.tr(
                                h.th.attr("scope", "col").children("Document"),
                                h.th.attr("scope", "col").children("Type"),
                                h.th.attr("scope", "col").children("Layout"),
                                h.th.attr("scope", "col").children("Language"),
                                h.th.attr("scope", "col").children("Degraded"),
                                h.th.attr("scope", "col").children("Expected decision"),
                                h.th.attr("scope", "col").children("Reviewed")
                              )
                            ),
                            h.tbody(rows.map(row))
                          )
                      )
              )
          ]
        }
      })
    )
  }
})

export const GroundTruthIndex = GroundTruthIndexNoDeps.pipe(
  Component.provide(ListGroundTruth.layer.pipe(Layer.provide(ClaimsClient.layer)))
)
