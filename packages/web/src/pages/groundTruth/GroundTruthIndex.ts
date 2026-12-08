import { DocumentType as DocumentTypeSchema, type GroundTruthSummary } from "@claim-intake/domain"
import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ClaimsClient } from "../../ClaimsClient.ts"
import { decisionLabels, documentTypeLabels, languageLabel, layoutLabels } from "../../components/format.ts"
import { Icon } from "../../components/Icon.ts"
import { ConnectionLost, withPrevious } from "../../components/Stale.ts"
import { ListGroundTruth } from "../../groundTruth/ListGroundTruth.ts"
import { AppRoute } from "../../routes.ts"

const GroundTruthRoute = AppRoute.subset(["GroundTruth"])

export const GroundTruthIndexMessage = UiSchema.TaggedEnum({
  SelectedType: { type: Schema.NullOr(DocumentTypeSchema) },
  SelectedDegraded: { degraded: Schema.NullOr(Schema.Literals(["yes", "no"])) }
})

/** The dataset documents, to open one and compare an eval run's output with its ground truth. */
export const GroundTruthIndexNoDeps = Html.component({
  name: "GroundTruthIndex",
  props: Schema.Struct({ route: GroundTruthRoute }),
  model: Schema.Null,
  message: GroundTruthIndexMessage,
  queries: { list: { query: ListGroundTruth, args: () => ({}) } }
}).make({
  init: () => null,
  update: {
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
      (search.type === undefined || d.documentType === search.type) &&
      (search.degraded === undefined || d.degraded === (search.degraded === "yes"))
    const filtered = search.type !== undefined || search.degraded !== undefined

    const row = (d: GroundTruthSummary) =>
      h.tr
        .key(d.id)
        .class("row")
        .attr("data-id", d.id)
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
              ? h.span.class("muted").children("Not a claim (triage)")
              : h.span.class("badge", `decision-${d.expectedDecision}`).children(decisionLabels[d.expectedDecision])
          )
        )

    const filters = h.div.class("page-actions").children(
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
            DocumentTypeSchema.literals.map((t) => h.option.key(t).attr("value", t).children(documentTypeLabels[t]))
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

    return h.section.class("page").children(
      h.div
        .class("page-head")
        .children(
          h.div(
            h.h1("Ground truth"),
            h.p
              .class("muted")
              .children(
                "Prediction vs ground truth: open a generated document to see where an eval run's values and boxes differ from its labels."
              )
          ),
          filters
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
          if (value.sources.length === 0)
            return h.div
              .class("card", "empty-state")
              .attr("data-testid", "gt-empty")
              .children(
                h.span.class("empty-icon").children(Icon(h, "chart")),
                h.h2("No evaluation results yet"),
                h.p("No evaluation results yet — run ", h.code("pnpm eval:ocr"), " or ", h.code("pnpm eval:all"), ".")
              )
          const total = value.documents.length
          const rows = value.documents.filter(keep)
          return h.div.class("card", "table-card").children(
            h.div.class("table-meta").children(
              h.span(filtered ? `${rows.length} of ${total} documents` : `${total} documents`),
              h.span
                .class("muted")
                .attr("data-testid", "sources")
                .children(
                  `Compared with: ${value.sources.map((s) => `${s.label}${s.synthetic ? " (synthetic)" : ""}`).join(", ")}`
                ),
              value.reviewedByHuman && h.span.class("chip", "chip-ok").children("labels spot-checked by a person")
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
                            h.th.attr("scope", "col").children("Expected decision")
                          )
                        ),
                        h.tbody(rows.map(row))
                      )
                  )
          )
        }
      })
    )
  }
})

export const GroundTruthIndex = GroundTruthIndexNoDeps.pipe(
  Component.provide(ListGroundTruth.layer.pipe(Layer.provide(ClaimsClient.layer)))
)
