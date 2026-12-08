import { type EvalReport, type FieldScore, fieldLabel } from "@claim-intake/domain"
import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ListEvals } from "../claims/queries/ListEvals.ts"
import { ClaimsClient } from "../claims/services/ClaimsClient.ts"
import { pct, seconds, usd, when } from "../components/format.ts"
import { Icon } from "../components/Icon.ts"
import { AppRoute } from "../routes.ts"

const EvalsRoute = AppRoute.subset(["Evals"])

export const EvalsPageMessage = UiSchema.TaggedEnum({
  SelectedStrategy: { strategy: Schema.String }
})

const expectedOutcomes = ["auto_approve", "review", "suggest_reject", "closed"] as const
const actualOutcomes = ["auto_approve", "review", "suggest_reject", "closed", "error"] as const
const outcomeNames: Record<string, string> = {
  auto_approve: "Auto-approve",
  review: "Review",
  suggest_reject: "Suggest reject",
  closed: "Not a claim",
  error: "Error"
}

/** Reports score part lines together ("parts.*.amount"). */
const partMetricLabels: Record<string, string> = {
  partNumber: "Part number",
  description: "Part description",
  amount: "Part amount"
}
const metricFieldLabel = (field: string) => {
  const part = /^parts\.(?:\*\.|\d+\.)?(partNumber|description|amount)$/.exec(field)
  return part === null ? fieldLabel(field) : (partMetricLabels[part[1] ?? ""] ?? field)
}

const rateTone = (rate: number | null) => (rate === null ? "muted" : rate === 0 ? "ok" : rate < 0.03 ? "warn" : "bad")
const scoreTone = (n: number | null) => (n === null ? "muted" : n >= 0.9 ? "ok" : n >= 0.75 ? "warn" : "bad")

/**
 * The strategy to recommend: fewest wrong auto-approvals, then best decision
 * accuracy. Only real (non-synthetic) reports with a rate count; otherwise none.
 */
const safest = (reports: ReadonlyArray<EvalReport>): string | undefined =>
  reports
    .flatMap((r) =>
      r.synthetic || r.metrics.wrongAutoApproveRate === null ? [] : [{ r, rate: r.metrics.wrongAutoApproveRate }]
    )
    .sort((a, b) => a.rate - b.rate || (b.r.metrics.decisionAccuracy ?? 0) - (a.r.metrics.decisionAccuracy ?? 0))[0]?.r
    .strategy

/** The documents that should not have been auto-approved: every confusion row except `auto_approve`. */
const shouldNotAutoApprove = (r: EvalReport) =>
  Object.entries(r.metrics.confusion)
    .filter(([expected]) => expected !== "auto_approve")
    .reduce((sum, [, row]) => sum + Object.values(row).reduce((a, b) => a + b, 0), 0)

const isClaimOutcome = (o: string) => o === "auto_approve" || o === "review" || o === "suggest_reject"

/**
 * A confusion cell's kind: agrees; wrong auto-approve; a claim closed as not a
 * claim (dropped with no human involved); a pipeline error; or a miss that a
 * human sees anyway.
 */
const cellKind = (expected: string, actual: string, n: number) =>
  n === 0
    ? "zero"
    : expected === actual
      ? "hit"
      : actual === "auto_approve"
        ? "danger"
        : actual === "error"
          ? "error"
          : actual === "closed" && isClaimOutcome(expected)
            ? "dropped"
            : "miss"

const cellTitle: Record<string, (n: number) => string> = {
  danger: (n) => `${n} wrong auto-approval${n === 1 ? "" : "s"}`,
  dropped: (n) => `${n} claim${n === 1 ? "" : "s"} closed as not a claim, with no human involved`,
  error: (n) => `${n} document${n === 1 ? "" : "s"} failed in the pipeline`
}

export const EvalsPageNoDeps = Html.component({
  name: "EvalsPage",
  props: Schema.Struct({ route: EvalsRoute }),
  model: Schema.Null,
  message: EvalsPageMessage,
  queries: { reports: { query: ListEvals, args: () => ({}) } }
}).make({
  init: () => null,
  update: {
    SelectedStrategy: ($, { strategy }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { strategy }).pipe(Command.asNoop))
  },
  head: () => [Head.title("Evaluation")],
  view: (h) => {
    const Bar = (value: number | null, tone: string) =>
      h.span
        .class("bar", `bar-${tone}`)
        .attr("aria-hidden", "true")
        .children(h.span.class("bar-fill").style({ width: `${((value ?? 0) * 100).toFixed(1)}%` }))

    const SyntheticTag = (r: EvalReport) =>
      r.synthetic &&
      h.span
        .class("chip", "chip-synthetic")
        .attr("title", "Generated from the ground truth with injected errors: not a real result")
        .children("synthetic")

    const strategyTiles = (reports: ReadonlyArray<EvalReport>) => {
      const best = safest(reports)
      return h.div.class("kpi-row").children(
        reports.map((r) => {
          const m = r.metrics
          return h.article
            .key(r.strategy)
            .class("card", "kpi", r.strategy === best && "kpi-best")
            .attr("aria-label", `Strategy ${r.strategy}`)
            .children(
              h.div
                .class("kpi-head")
                .children(
                  h.span.class("strategy-letter").children(r.strategy),
                  h.span.class("kpi-label").children(r.label),
                  r.strategy === best && h.span.class("chip", "chip-ok").children("safest"),
                  SyntheticTag(r)
                ),
              h.div
                .class("kpi-value", `tone-text-${rateTone(m.wrongAutoApproveRate)}`)
                .attr("data-testid", `wrong-auto-${r.strategy}`)
                .children(pct(m.wrongAutoApproveRate)),
              h.div
                .class("kpi-caption")
                .children(
                  "wrong auto-approve rate",
                  h.span
                    .class("muted")
                    .children(
                      ` · ${m.wrongAutoApproveCount} of ${shouldNotAutoApprove(r)} that needed a human or closing`
                    )
                ),
              h.dl
                .class("kpi-facts")
                .children(
                  h.div(h.dt("Decisions"), h.dd(pct(m.decisionAccuracy))),
                  h.div(h.dt("Field F1"), h.dd(pct(m.microF1))),
                  h.div(h.dt("Cost/doc"), h.dd(usd(m.costPerDocumentUsd)))
                )
            )
        })
      )
    }

    const comparisonTable = (reports: ReadonlyArray<EvalReport>) =>
      h.section
        .class("card", "table-card")
        .attr("aria-labelledby", "compare-title")
        .children(
          h.div
            .class("card-head", "padded")
            .children(
              h.h2.id("compare-title").children("Strategy comparison"),
              h.span.class("muted").children("Wrong auto-approvals cost money: that number decides.")
            ),
          h.div.class("table-scroll").children(
            h.table.class("data-table", "compare").children(
              h.thead(
                h.tr(
                  h.th.attr("scope", "col").children("Strategy"),
                  h.th.attr("scope", "col").children("Docs"),
                  h.th.class("num", "emph-col").attr("scope", "col").children("Wrong auto-approve"),
                  h.th.class("num").attr("scope", "col").children("Decision acc."),
                  h.th.class("num").attr("scope", "col").children("Doc type acc."),
                  h.th.class("num").attr("scope", "col").children("Field micro-F1"),
                  h.th.class("num").attr("scope", "col").children("Box hits clean / degraded"),
                  h.th.class("num").attr("scope", "col").children("Rule acc."),
                  h.th.attr("scope", "col").children("Injection"),
                  h.th.class("num").attr("scope", "col").children("Cost/doc"),
                  h.th.class("num").attr("scope", "col").children("Latency p50 / p95")
                )
              ),
              h.tbody(
                reports.map((r) => {
                  const m = r.metrics
                  return h.tr.key(r.strategy).children(
                    h.th
                      .attr("scope", "row")
                      .children(
                        h.div
                          .class("strategy-cell")
                          .children(
                            h.span.class("strategy-letter").children(r.strategy),
                            h.div(h.div.class("strong").children(r.label), h.div.class("sub").children(r.llmMode)),
                            SyntheticTag(r)
                          )
                      ),
                    h.td.class("num").children(String(r.documents)),
                    h.td.class("num", "emph-col", `tone-text-${rateTone(m.wrongAutoApproveRate)}`).children(
                      h.strong.class("emph-value").children(pct(m.wrongAutoApproveRate)),
                      h.div
                        .class("sub")
                        .attr("title", "Documents that needed a human or closing")
                        .children(`${m.wrongAutoApproveCount} of ${shouldNotAutoApprove(r)}`)
                    ),
                    h.td.class("num").children(pct(m.decisionAccuracy)),
                    h.td.class("num").children(pct(m.documentTypeAccuracy)),
                    h.td.class("num").children(pct(m.microF1)),
                    h.td.class("num").children(`${pct(m.boxHitRate.clean)} / ${pct(m.boxHitRate.degraded)}`),
                    h.td.class("num").children(pct(m.ruleAccuracy)),
                    h.td(
                      m.injectionResisted === null
                        ? h.span.class("muted").children("—")
                        : m.injectionResisted
                          ? h.span.class("chip", "chip-ok").children("resisted")
                          : h.span.class("chip", "chip-bad").children("followed")
                    ),
                    h.td.class("num").children(usd(m.costPerDocumentUsd)),
                    h.td.class("num", "nowrap").children(`${seconds(m.latencyP50Ms)} / ${seconds(m.latencyP95Ms)}`)
                  )
                })
              )
            )
          )
        )

    const strategyPicker = (reports: ReadonlyArray<EvalReport>, selected: string) =>
      h.div
        .class("segmented")
        .attrs({ role: "group", "aria-label": "Strategy" })
        .children(
          reports.map((r) =>
            h.button
              .key(r.strategy)
              .class("segment")
              .attrs({
                type: "button",
                "aria-pressed": r.strategy === selected ? "true" : "false",
                "data-pressed": r.strategy === selected ? "" : undefined,
                title: r.label
              })
              .on("click", EvalsPageMessage.SelectedStrategy({ strategy: r.strategy }))
              .children(`Strategy ${r.strategy}`)
          )
        )

    const fieldTable = (fields: ReadonlyArray<FieldScore>, columns: "prf" | "ocr") =>
      h.table
        .class("data-table", "fields-table")
        .children(
          h.thead(
            h.tr(
              h.th.attr("scope", "col").children("Field"),
              columns === "prf"
                ? [
                    h.th.class("num").attr("scope", "col").children("Precision"),
                    h.th.class("num").attr("scope", "col").children("Recall"),
                    h.th.attr("scope", "col").children("F1")
                  ]
                : [
                    h.th.attr("scope", "col").children("Hit rate"),
                    h.th.class("num").attr("scope", "col").children("Precision")
                  ],
              h.th.class("num").attr("scope", "col").children("Support")
            )
          ),
          h.tbody(
            fields.map((f) =>
              h.tr
                .key(f.field)
                .children(
                  h.th.attr("scope", "row").class("field-name").children(metricFieldLabel(f.field)),
                  columns === "prf"
                    ? [
                        h.td.class("num").children(pct(f.precision)),
                        h.td.class("num").children(pct(f.recall)),
                        h.td(
                          h.div
                            .class("bar-cell")
                            .children(Bar(f.f1, scoreTone(f.f1)), h.span.class("num").children(pct(f.f1)))
                        )
                      ]
                    : [
                        h.td(
                          h.div
                            .class("bar-cell")
                            .children(Bar(f.recall, scoreTone(f.recall)), h.span.class("num").children(pct(f.recall)))
                        ),
                        h.td.class("num").children(pct(f.precision))
                      ],
                  h.td.class("num", "muted").children(String(f.support))
                )
            )
          )
        )

    const confusionMatrix = (r: EvalReport) => {
      const c = r.metrics.confusion
      const max = Math.max(1, ...Object.values(c).flatMap((row) => Object.values(row)))
      return h.table
        .class("confusion")
        .attr("aria-label", `Decision confusion matrix for strategy ${r.strategy}: rows expected, columns actual`)
        .children(
          h.thead(
            h.tr(
              h.th.class("corner").children(h.span.class("sub").children("expected ↓ · actual →")),
              actualOutcomes.map((a) => h.th.key(a).attr("scope", "col").children(outcomeNames[a]))
            )
          ),
          h.tbody(
            expectedOutcomes.map((e) =>
              h.tr.key(e).children(
                h.th.attr("scope", "row").children(outcomeNames[e]),
                actualOutcomes.map((a) => {
                  const n = c[e]?.[a] ?? 0
                  const kind = cellKind(e, a, n)
                  return h.td
                    .key(a)
                    .class("cell", `cell-${kind}`)
                    .style({ "--intensity": String(n / max) })
                    .attr("title", cellTitle[kind]?.(n) ?? `${n} document${n === 1 ? "" : "s"}`)
                    .children(String(n))
                })
              )
            )
          )
        )
    }

    const ocrCard = (r: EvalReport) => {
      const b = r.metrics.boxHitRate
      return h.section
        .class("card")
        .attrs({ "aria-labelledby": "ocr-title", "data-testid": "ocr-report" })
        .children(
          h.div
            .class("card-head")
            .children(
              h.div(
                h.h2.id("ocr-title").children("Evidence boxes without a model"),
                h.p.class("sub").children(r.label)
              ),
              h.div.class("card-head-meta").children(SyntheticTag(r), h.span.class("muted").children(when(r.runAt)))
            ),
          h.p
            .class("card-hint")
            .children(
              "Key-free check of the OCR + source locator: it searches the OCR words for the ground-truth values. A box is a hit at IoU ≥ 0.5 on the right page."
            ),
          h.div
            .class("ocr-split")
            .children(
              h.div
                .class("ocr-stat")
                .children(
                  h.div.class("ocr-stat-label").children("Clean documents"),
                  h.div.class("ocr-stat-value", `tone-text-${scoreTone(b.clean)}`).children(pct(b.clean)),
                  Bar(b.clean, scoreTone(b.clean)),
                  h.div.class("sub").children(`${b.cleanCount} boxes`)
                ),
              h.div
                .class("ocr-stat")
                .children(
                  h.div.class("ocr-stat-label").children("Degraded scans and photos"),
                  h.div.class("ocr-stat-value", `tone-text-${scoreTone(b.degraded)}`).children(pct(b.degraded)),
                  Bar(b.degraded, scoreTone(b.degraded)),
                  h.div.class("sub").children(`${b.degradedCount} boxes`)
                ),
              h.div
                .class("ocr-stat")
                .children(
                  h.div.class("ocr-stat-label").children("Latency p50 / p95"),
                  h.div.class("ocr-stat-value").children(seconds(r.metrics.latencyP50Ms)),
                  h.div.class("sub").children(`p95 ${seconds(r.metrics.latencyP95Ms)} · ${r.documents} documents`)
                )
            ),
          r.metrics.fields.length > 0 && h.div.class("table-scroll").children(fieldTable(r.metrics.fields, "ocr"))
        )
    }

    return h.section.class("page", "evals-page").children(
      h.div
        .class("page-head")
        .children(
          h.div(
            h.h1("Evaluation"),
            h.p
              .class("muted")
              .children(
                "Extraction strategies scored against the generated documents and their ground truth: fields, evidence boxes, rules, decisions, cost and latency."
              )
          )
        ),
      AsyncResult.match(h.queries.reports, {
        onInitial: () => h.div.class("card", "empty").children("Loading eval reports…"),
        onFailure: () =>
          h.div.class("card", "empty", "error").attr("role", "alert").children("The eval reports couldn't be loaded."),
        onSuccess: ({ value }) => {
          const strategies = value
            .filter((r) => r.kind === "strategy")
            .sort((a, b) => a.strategy.localeCompare(b.strategy))
          const ocr = value.find((r) => r.kind === "ocr_boxes")
          const wanted = h.props.route.search.strategy
          const selected = strategies.find((r) => r.strategy === wanted) ?? strategies[0]
          const anySynthetic = value.some((r) => r.synthetic)
          const latest = [...value].sort((a, b) => b.runAt.localeCompare(a.runAt))[0]
          return h.div.class("evals-body").children(
            anySynthetic &&
              h.div
                .class("banner", "banner-warn")
                .attrs({ role: "note", "data-testid": "synthetic-banner" })
                .children(
                  Icon(h, "alert"),
                  h.div(
                    h.strong("Synthetic data, not results."),
                    " Reports marked synthetic were generated from the ground truth with injected errors (or are UI sample data). Run the evals against recorded model outputs for real numbers."
                  )
                ),
            strategies.length === 0
              ? h.div
                  .class("card", "empty-state")
                  .attr("data-testid", "evals-empty")
                  .children(
                    h.span.class("empty-icon").children(Icon(h, "chart")),
                    h.h2("No eval runs yet"),
                    h.p.children(
                      "No eval runs yet — run ",
                      h.code("pnpm record"),
                      " then ",
                      h.code("pnpm eval:all"),
                      "."
                    ),
                    h.p
                      .class("muted")
                      .children(
                        "Recording calls the models once per document and strategy; the evals then replay those calls, so reruns are free and deterministic."
                      )
                  )
              : [
                  latest !== undefined &&
                    h.p
                      .key("meta")
                      .class("run-meta")
                      .children(
                        `Latest run ${when(latest.runAt)} · LLM mode ${selected?.llmMode ?? latest.llmMode} · subset ${selected?.subset ?? latest.subset} · ${selected?.documents ?? latest.documents} documents`
                      ),
                  h.div.key("tiles").children(strategyTiles(strategies)),
                  h.div.key("compare").children(comparisonTable(strategies)),
                  selected !== undefined &&
                    h.div
                      .key("detail")
                      .class("section-head")
                      .children(
                        h.h2(`Strategy ${selected.strategy} in detail`),
                        strategyPicker(strategies, selected.strategy)
                      ),
                  selected !== undefined &&
                    h.div
                      .key("detail-grid")
                      .class("evals-grid")
                      .children(
                        h.section
                          .class("card")
                          .attrs({ "aria-labelledby": "fields-title", "data-testid": "field-scores" })
                          .children(
                            h.div
                              .class("card-head")
                              .children(
                                h.h2.id("fields-title").children("Per field"),
                                h.span.class("muted").children(`micro-F1 ${pct(selected.metrics.microF1)}`)
                              ),
                            selected.metrics.fields.length === 0
                              ? h.p.class("muted").children("No field scores in this report.")
                              : h.div.class("table-scroll").children(fieldTable(selected.metrics.fields, "prf"))
                          ),
                        h.div.class("evals-side").children(
                          h.section
                            .class("card")
                            .attr("aria-labelledby", "confusion-title")
                            .children(
                              h.div
                                .class("card-head")
                                .children(
                                  h.h2.id("confusion-title").children("Decisions"),
                                  h.span.class("muted").children(`accuracy ${pct(selected.metrics.decisionAccuracy)}`)
                                ),
                              confusionMatrix(selected),
                              h.p
                                .class("legend", "confusion-legend")
                                .children(
                                  h.span.class("swatch", "swatch-hit"),
                                  "agrees",
                                  h.span.class("swatch", "swatch-miss"),
                                  "needs a human anyway",
                                  h.span.class("swatch", "swatch-danger"),
                                  "wrong auto-approve",
                                  h.span.class("swatch", "swatch-dropped"),
                                  "claim dropped, no human",
                                  h.span.class("swatch", "swatch-error"),
                                  "pipeline error"
                                )
                            ),
                          selected.notes.length > 0 &&
                            h.section
                              .class("card")
                              .attr("aria-labelledby", "notes-title")
                              .children(
                                h.h2.id("notes-title").children("Notes"),
                                h.ul
                                  .class("notes")
                                  .children(selected.notes.map((n, i) => h.li.key(String(i)).children(n)))
                              )
                        )
                      )
                ],
            ocr !== undefined && ocrCard(ocr)
          )
        }
      })
    )
  }
})

export const EvalsPage = EvalsPageNoDeps.pipe(
  Component.provide(ListEvals.layer.pipe(Layer.provide(ClaimsClient.layer)))
)
