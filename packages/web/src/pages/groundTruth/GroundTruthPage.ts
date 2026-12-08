/**
 * One dataset document, read-only: the original page with the ground-truth
 * boxes, the expected values, rule results and decision, and the error
 * analysis against an eval run that scored this document: its located boxes
 * drawn next to the truth's, and every value, box, rule and decision that
 * disagrees marked.
 *
 * Keys: j / k next and previous document.
 */
import {
  type Comparison,
  type DecisionOutcome,
  type DocumentType,
  fieldGroups,
  fieldLabel,
  fieldPaths,
  type GroundTruthDetail,
  getFieldValue,
  groundTruthPagePath,
  type RuleStatus,
  ruleIds,
  ruleTitles,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { ClaimsClient } from "../../ClaimsClient.ts"
import { type BoxStatus, compareField, extraPartPaths, type FieldComparison } from "../../components/compare.ts"
import {
  decisionLabels,
  documentTypeLabels,
  fieldValueText,
  languageLabel,
  layoutLabels,
  ruleStatusLabels,
  when
} from "../../components/format.ts"
import { Icon } from "../../components/Icon.ts"
import { clampZoom, PageViewer, RevealField, type ViewerBox, zoomFor } from "../../components/PageViewer.ts"
import { ConnectionLost, withPrevious } from "../../components/Stale.ts"
import { GetGroundTruth } from "../../groundTruth/GetGroundTruth.ts"
import { AppRoute } from "../../routes.ts"

const DocumentRoute = AppRoute.subset(["GroundTruthDocument"])
const Navigation = Router.navigable(AppRoute)

export const GroundTruthPageMessage = UiSchema.TaggedEnum({
  HoveredField: { path: Schema.NullOr(Schema.String) },
  ClickedField: { path: Schema.String },
  ClickedBox: { path: Schema.String },
  ClickedZoom: { zoom: Schema.Number },
  ClickedPage: { page: Schema.Number },
  ToggledLabels: {},
  SelectedComparison: { source: Schema.String },
  PressedNext: {},
  PressedPrevious: {}
})

const GroundTruthPageDef = Html.component({
  name: "GroundTruthPage",
  props: Schema.Struct({ route: DocumentRoute }),
  model: Schema.Struct({
    hovered: Schema.NullOr(Schema.String),
    focused: Schema.NullOr(Schema.String),
    /** Bumped on every field click, so clicking the same field scrolls again. */
    scrollSeq: Schema.Number,
    revealSeq: Schema.Number,
    zoom: Schema.Number,
    page: Schema.Number,
    labels: Schema.Boolean
  }),
  message: GroundTruthPageMessage,
  queries: {
    detail: {
      query: GetGroundTruth,
      args: ({ props }) => ({ params: { id: props.route.params.id } }),
      dropPrevious: true
    }
  },
  restore: (model) => ({ ...model, hovered: null })
})

type Model = typeof GroundTruthPageDef.model.Type

// ---------------------------------------------------------------------------
// Comparison

/** The selected run: `?compare=<source>`, "none", or by default the OCR report (else the first run). */
const selectedComparison = (detail: GroundTruthDetail, compare: string | undefined): Comparison | null => {
  if (compare === "none") return null
  return (
    detail.comparisons.find((c) => c.source === compare) ??
    detail.comparisons.find((c) => c.kind === "ocr_boxes") ??
    detail.comparisons[0] ??
    null
  )
}

interface Analysis {
  readonly run: Comparison
  readonly fields: ReadonlyMap<string, FieldComparison>
  readonly extraParts: ReadonlyArray<string>
  readonly valueMismatches: number
  readonly boxMisses: number
}

const analyse = (detail: GroundTruthDetail, run: Comparison | null): Analysis | null => {
  if (run === null) return null
  const values = detail.truth.values
  const extraParts = extraPartPaths(values, run)
  const paths = new Set([...(values ? fieldPaths(values) : []), ...Object.keys(detail.truth.boxes), ...extraParts])
  const fields = new Map([...paths].map((p) => [p, compareField(p, values, detail.truth.boxes, run)] as const))
  const all = [...fields.values()]
  return {
    run,
    fields,
    extraParts,
    valueMismatches: all.filter((f) => f.valueMismatch).length,
    boxMisses: all.filter((f) => f.box._tag === "miss").length
  }
}

const boxText = (b: BoxStatus): string | null =>
  b._tag === "none"
    ? null
    : b._tag === "hit"
      ? `box IoU ${b.iou.toFixed(2)}`
      : b.reason === "missing"
        ? "box missing"
        : b.reason === "other_page"
          ? "box on another page"
          : `box miss, IoU ${(b.iou ?? 0).toFixed(2)}`

const shortSource = (run: Comparison) =>
  run.kind === "ocr_boxes" ? "OCR" : `Strategy ${run.source.replace(/^.*strategy-/, "")}`

/** An eval run's decision: a claim outcome, or `triage` (routed to a person as not a claim). */
const decisionText = (decision: string) =>
  decision === "triage" ? "Triage (not a claim)" : (decisionLabels[decision as DecisionOutcome] ?? decision)

/** "Strategy B: Review ✓" or "Strategy B: Invoice  differs". */
const comparedValue = <M>(h: Html.H<M>, run: Comparison, text: string, mismatch: boolean, testId?: string) =>
  h.span
    .class("gt-compared-value", mismatch ? "is-mismatch" : "is-match")
    .attr("data-testid", testId)
    .children(
      `${shortSource(run)}: ${text}`,
      mismatch ? h.span.class("chip", "chip-bad").children("differs") : Icon(h, "check")
    )

// ---------------------------------------------------------------------------
// Fragments

const viewer = GroundTruthPageDef.fragment((h, detail: GroundTruthDetail, model: Model, analysis: Analysis | null) => {
  const pageCount = detail.pages.length
  const page = Math.min(Math.max(1, model.page), Math.max(1, pageCount))
  const info = detail.pages[page - 1]
  const truthBoxes = Object.entries(detail.truth.boxes).filter(([, b]) => b.page === page)
  // Fields that share one box (company and installer, say) get one label.
  const boxKey = (b: (typeof truthBoxes)[number][1]) => `${b.box.x},${b.box.y},${b.box.width},${b.box.height}`
  const sameBox = new Map<string, Array<string>>()
  for (const [path, b] of truthBoxes) sameBox.set(boxKey(b), [...(sameBox.get(boxKey(b)) ?? []), path])
  const labelFor = (path: string, b: (typeof truthBoxes)[number][1]) => {
    const group = sameBox.get(boxKey(b)) ?? [path]
    return group[0] === path ? group.map(fieldLabel).join(" · ") : undefined
  }
  const compared: ReadonlyArray<ViewerBox> =
    analysis === null
      ? []
      : Object.entries(analysis.run.boxes).flatMap(([path, located]) =>
          located !== null && located.page === page
            ? [
                {
                  key: `compare-${path}`,
                  path,
                  box: located.box,
                  classes: [
                    "box-compare",
                    analysis.fields.get(path)?.box._tag === "miss" && "is-miss",
                    (model.hovered === path || model.focused === path) && "is-hovered"
                  ],
                  interactive: false
                }
              ]
            : []
        )
  const truth: ReadonlyArray<ViewerBox> = truthBoxes.map(([path, b]) => {
    const f = analysis?.fields.get(path)
    return {
      key: `truth-${path}`,
      path,
      box: b.box,
      classes: [
        "box-truth",
        b.approximate && "is-approximate",
        f?.box._tag === "miss" && "is-miss",
        f?.valueMismatch === true && "is-mismatch",
        model.hovered === path && "is-hovered",
        model.focused === path && "is-focused"
      ],
      label: model.labels ? labelFor(path, b) : undefined,
      title: `${fieldLabel(path)}${b.approximate ? " (approximate box)" : ""}`,
      interactive: true
    }
  })
  const focusedBox = model.focused === null ? undefined : detail.truth.boxes[model.focused]
  return PageViewer(h, {
    src: info === undefined ? null : groundTruthPagePath(detail.truth.id, page),
    alt: `Page ${page} of ${detail.truth.file}`,
    size: info ?? null,
    page,
    pageCount,
    zoom: model.zoom,
    boxes: [...compared, ...truth],
    scrollTo: { box: focusedBox?.page === page ? focusedBox.box : null, seq: model.scrollSeq },
    onZoom: (zoom) => GroundTruthPageMessage.ClickedZoom({ zoom }),
    onPage: (page) => GroundTruthPageMessage.ClickedPage({ page }),
    onHover: (path) => GroundTruthPageMessage.HoveredField({ path }),
    onClickBox: (path) => GroundTruthPageMessage.ClickedBox({ path }),
    toolbar: h.button
      .class("text-button", "labels-toggle")
      .attrs({ type: "button", "aria-pressed": `${model.labels}` })
      .on("click", GroundTruthPageMessage.ToggledLabels())
      .children(model.labels ? "Hide labels" : "Show labels")
  })
})

const fieldRow = GroundTruthPageDef.fragment(
  (h, detail: GroundTruthDetail, model: Model, path: string, analysis: Analysis | null, extra: boolean) => {
    const truth = detail.truth
    const value = extra || truth.values === null ? null : getFieldValue(truth.values, path)
    const box = truth.boxes[path]
    const f = analysis?.fields.get(path)
    const label = fieldLabel(path)
    const boxInfo = f === undefined ? null : boxText(f.box)
    return h.li
      .key(path)
      .class(
        "gt-field",
        model.hovered === path && "is-hovered",
        model.focused === path && "is-focused",
        f?.valueMismatch === true && "has-value-mismatch",
        f?.box._tag === "miss" && "has-box-miss"
      )
      .attrs({ "data-path": path })
      .on("pointerenter", GroundTruthPageMessage.HoveredField({ path }))
      .on("pointerleave", GroundTruthPageMessage.HoveredField({ path: null }))
      .children(
        h.button
          .class("gt-field-name", box === undefined && "no-source")
          .attrs({ type: "button", title: box === undefined ? "Not on the page" : `Show ${label} on the page` })
          .on("click", GroundTruthPageMessage.ClickedField({ path }))
          .children(
            h.span.class("field-label").children(label),
            box === undefined
              ? h.span
                  .class("box-dot", "box-dot-none")
                  .attrs({ title: "No box: not on the page", "aria-hidden": "true" })
              : h.span
                  .class("box-dot", box.approximate && "box-dot-approx")
                  .attrs({ title: box.approximate ? "Approximate box" : "Box", "aria-hidden": "true" })
          ),
        extra
          ? h.span.class("gt-value", "muted").children("not in the truth")
          : h.span
              .class("gt-value", value === null && "muted")
              .attr("data-testid", `value-${path}`)
              .children(fieldValueText(path, value)),
        f !== undefined &&
          (f.compared !== undefined || boxInfo !== null) &&
          h.div.class("gt-compared").children(
            f.compared !== undefined &&
              h.span
                .class("gt-compared-value", f.valueMismatch ? "is-mismatch" : "is-match")
                .attr("data-testid", "compared-value")
                .children(
                  h.span.class("gt-compared-source").children(`${shortSource(analysis!.run)}:`),
                  " ",
                  f.compared === null
                    ? h.em("not found")
                    : h.span.class("gt-compared-text").attr("title", String(f.compared)).children(String(f.compared)),
                  f.valueMismatch ? h.span.class("chip", "chip-bad").children("mismatch") : Icon(h, "check")
                ),
            boxInfo !== null &&
              h.span
                .class("gt-box-status", f.box._tag === "miss" ? "is-miss" : "is-hit")
                .attr("data-testid", "box-status")
                .children(boxInfo)
          )
      )
  }
)

const fieldsCard = GroundTruthPageDef.fragment(
  (h, detail: GroundTruthDetail, model: Model, values: WarrantyClaim, analysis: Analysis | null) => {
    const partPaths = values.parts.flatMap((_, i) => [
      `parts.${i}.partNumber`,
      `parts.${i}.description`,
      `parts.${i}.amount`
    ])
    const extra = analysis?.extraParts ?? []
    const groups = [
      ...fieldGroups.map((g) => ({ title: g.title, paths: g.fields as ReadonlyArray<string> })),
      ...(partPaths.length + extra.length > 0 ? [{ title: "Parts", paths: [...partPaths, ...extra] }] : [])
    ]
    return h.section
      .class("card")
      .attr("aria-labelledby", "gt-fields-title")
      .children(
        h.div
          .class("card-head")
          .children(
            h.h2.id("gt-fields-title").children("Expected values"),
            h.span
              .class("legend")
              .children(
                h.span.class("box-dot"),
                "box",
                h.span.class("box-dot", "box-dot-approx"),
                "approximate",
                h.span.class("box-dot", "box-dot-none"),
                "not on the page"
              )
          ),
        h.p.class("card-hint").children("Click a field name to find it on the page."),
        groups.map((g) =>
          h.div
            .key(g.title)
            .class("field-group")
            .children(
              h.h3(g.title),
              h.ul
                .class("fields", "gt-fields")
                .children(g.paths.map((path) => fieldRow(h, detail, model, path, analysis, extra.includes(path))))
            )
        )
      )
  }
)

const rulesCard = GroundTruthPageDef.fragment((h, detail: GroundTruthDetail, analysis: Analysis | null) => {
  const ran = analysis?.run.kind === "strategy" ? analysis.run : null
  const ranRules = new Map((ran?.rules ?? []).map((r) => [r.rule, r.status]))
  const rows = ruleIds.map((rule) => {
    const expected: RuleStatus = detail.truth.expectedRules?.[rule] ?? "unknown"
    const got = ranRules.get(rule)
    return { rule, expected, got, mismatch: got !== undefined && got !== expected }
  })
  return h.section
    .class("card")
    .attr("aria-labelledby", "gt-rules-title")
    .children(
      h.div
        .class("card-head")
        .children(
          h.h2.id("gt-rules-title").children("Expected rule results"),
          ran !== null &&
            h.span
              .class("muted")
              .children(
                ran.rules === null
                  ? `${shortSource(ran)}: rule results not recorded`
                  : `${rows.filter((r) => r.mismatch).length} differ from ${shortSource(ran)}`
              )
        ),
      h.ul.class("gt-rules").children(
        rows.map(({ rule, expected, got, mismatch }) =>
          h.li
            .key(rule)
            .class("gt-rule", mismatch && "has-value-mismatch")
            .attr("data-rule", rule)
            .children(
              h.span.class("gt-rule-title").children(h.strong(rule), " ", ruleTitles[rule]),
              h.span
                .class("gt-rule-status", `rule-${expected}`)
                .attr("data-testid", `rule-${rule}`)
                .children(ruleStatusLabels[expected]),
              ran !== null &&
                (got === undefined
                  ? h.span.class("muted").children("—")
                  : comparedValue(h, ran, ruleStatusLabels[got as RuleStatus] ?? got, mismatch))
            )
        )
      )
    )
})

const degradationText = (d: GroundTruthDetail["truth"]["degradation"]) =>
  d === null
    ? "none (clean)"
    : [
        d.rotationDeg !== 0 && `rotated ${d.rotationDeg}°`,
        d.perspective && "perspective",
        d.shadow && "shadow",
        d.blur > 0 && `blur ${d.blur}`,
        d.jpegQuality !== null && `JPEG q${d.jpegQuality}`,
        d.lowContrast && "low contrast"
      ]
        .filter(Boolean)
        .join(", ") || "degraded"

const documentCard = GroundTruthPageDef.fragment((h, detail: GroundTruthDetail, analysis: Analysis | null) => {
  const t = detail.truth
  const ran = analysis?.run.kind === "strategy" ? analysis.run : null
  // A document that isn't a claim should go to a person for triage.
  const expectedOutcome = t.expectedDecision ?? "triage"
  const typeMismatch = ran !== null && ran.predictedType !== null && ran.predictedType !== t.documentType
  const decisionMismatch = ran !== null && ran.decision !== null && ran.decision !== expectedOutcome
  return h.section
    .class("card")
    .attr("aria-labelledby", "gt-doc-title")
    .children(
      h.div.class("card-head").children(h.h2.id("gt-doc-title").children("Document")),
      h.div
        .class("gt-doc-grid")
        .children(
          h.div
            .class("gt-doc-field", typeMismatch && "has-value-mismatch")
            .children(
              h.span.class("field-label").children("Document type"),
              h.span
                .class("gt-value")
                .attr("data-testid", "document-type")
                .children(documentTypeLabels[t.documentType]),
              ran !== null &&
                ran.predictedType !== null &&
                comparedValue(
                  h,
                  ran,
                  documentTypeLabels[ran.predictedType as DocumentType] ?? ran.predictedType,
                  typeMismatch
                )
            ),
          h.div
            .class("gt-doc-field", decisionMismatch && "has-value-mismatch")
            .children(
              h.span.class("field-label").children("Expected decision"),
              h.span.class("gt-value").attr("data-testid", "expected-decision").children(decisionText(expectedOutcome)),
              ran !== null &&
                ran.decision !== null &&
                comparedValue(h, ran, decisionText(ran.decision), decisionMismatch, "compared-decision")
            )
        ),
      t.notes !== "" && h.p.class("note").children(t.notes),
      h.details
        .class("gt-details")
        .children(
          h.summary("How the document was generated"),
          h.dl
            .class("gt-facts")
            .children(
              h.dt("Layout"),
              h.dd(layoutLabels[t.layout]),
              h.dt("Language"),
              h.dd(languageLabel(t.templateLanguage, t.fillLanguage)),
              h.dt("Received"),
              h.dd(t.receivedDate),
              h.dt("Degradation"),
              h.dd(degradationText(t.degradation)),
              t.handwritten && [h.dt("Handwritten"), h.dd("yes")],
              t.tags.length > 0 && [
                h.dt("Tags"),
                h.dd
                  .class("chips")
                  .children(t.tags.map((tag) => h.span.key(tag).class("chip", "chip-muted").children(tag)))
              ]
            )
        )
    )
})

const compareCard = GroundTruthPageDef.fragment(
  (h, detail: GroundTruthDetail, analysis: Analysis | null, compare: string | undefined) => {
    const run = analysis?.run ?? null
    return h.section
      .class("card", "gt-compare")
      .attrs({ "aria-labelledby": "gt-compare-title", "data-testid": "compare-card" })
      .children(
        h.div
          .class("card-head")
          .children(
            h.h2.id("gt-compare-title").children("Error analysis"),
            h.span
              .class("legend", "gt-legend")
              .children(
                h.span.class("swatch-box", "swatch-truth"),
                "truth",
                h.span.class("swatch-box", "swatch-truth", "is-approximate"),
                "approximate",
                run !== null && [h.span.class("swatch-box", "swatch-compare"), shortSource(run)],
                run !== null && [h.span.class("swatch-box", "swatch-miss"), "miss"]
              )
          ),
        detail.comparisons.length === 0
          ? h.p.class("muted").children("No eval run has scored this document yet. Run the evals to compare.")
          : h.label.class("stack").children(
              h.span.class("label").children("Compare with"),
              h.select
                .attrs({ "data-testid": "compare-select" })
                .value(run?.source ?? (compare === "none" ? "none" : ""))
                .on("change", ({ value }) => GroundTruthPageMessage.SelectedComparison({ source: value }))
                .children(
                  h.option.attr("value", "none").children("Nothing (truth only)"),
                  detail.comparisons.map((c) => h.option.key(c.source).attr("value", c.source).children(c.label))
                )
            ),
        run !== null &&
          analysis !== null &&
          h.div.class("gt-run").children(
            run.synthetic &&
              h.div
                .class("banner", "banner-warn", "gt-synthetic")
                .attrs({ role: "note", "data-testid": "synthetic-run" })
                .children(
                  Icon(h, "alert"),
                  h.span(
                    h.strong("Synthetic, not a result. "),
                    "These values were generated from the ground truth with injected errors, to exercise this view."
                  )
                ),
            h.p
              .class("sub")
              .children(
                run.kind === "ocr_boxes"
                  ? "Locates the true values on the page with OCR, no model: only boxes are compared."
                  : "Extracted values and located boxes of this run.",
                run.runAt !== "" && ` Run ${when(run.runAt)}.`
              ),
            run.error !== null && h.p.class("field-error").attr("role", "alert").children(`Error: ${run.error}`),
            h.div
              .class("gt-summary")
              .attr("data-testid", "mismatch-summary")
              .children(
                run.kind === "strategy" &&
                  h.span
                    .class("chip", analysis.valueMismatches > 0 ? "chip-bad" : "chip-ok")
                    .children(
                      `${analysis.valueMismatches} value mismatch${analysis.valueMismatches === 1 ? "" : "es"}`
                    ),
                h.span
                  .class("chip", analysis.boxMisses > 0 ? "chip-warn" : "chip-ok")
                  .children(`${analysis.boxMisses} box miss${analysis.boxMisses === 1 ? "" : "es"} (IoU < 0.5)`)
              )
          )
      )
  }
)

const header = GroundTruthPageDef.fragment((h, detail: GroundTruthDetail, compare: string | undefined) => {
  const t = detail.truth
  const navLink = (id: string | null, icon: "chevronLeft" | "chevronRight", text: string, key: string) =>
    id === null
      ? h.span.class("button", "button-small", "is-disabled").attr("aria-disabled", "true").children(text)
      : h.a
          .class("button", "button-small")
          .attrs({
            href: AppRoute.GroundTruthDocument.href({ params: { id }, search: searchOf(compare) }),
            title: `${text} (${key})`,
            "aria-keyshortcuts": key
          })
          .children(icon === "chevronLeft" && Icon(h, icon), text, icon === "chevronRight" && Icon(h, icon))
  return h.header.class("claim-head").children(
    h.div
      .class("claim-head-main")
      .children(
        h.a.class("back").attr("href", AppRoute.GroundTruth.href()).children(Icon(h, "chevronLeft"), "All documents"),
        h.h1(t.id),
        h.div
          .class("claim-meta")
          .children(
            h.span.class("mono").children(t.file),
            h.span(documentTypeLabels[t.documentType]),
            h.span(layoutLabels[t.layout]),
            h.span(languageLabel(t.templateLanguage, t.fillLanguage)),
            t.degradation !== null && h.span.class("chip", "chip-warn").children("degraded")
          )
      ),
    h.div.class("actions").children(
      h.div
        .class("action-buttons")
        .attrs({ role: "group", "aria-label": "Documents" })
        .children(
          navLink(detail.previous, "chevronLeft", "Previous", "k"),
          navLink(detail.next, "chevronRight", "Next", "j")
        ),
      h.span.class("sub", "action-hint").children("j / k next / previous")
    )
  )
})

// ---------------------------------------------------------------------------

const detailOf = (result: AsyncResult.AsyncResult<GroundTruthDetail, unknown>) =>
  Option.getOrNull(AsyncResult.value(result))

const searchOf = (compare: string | undefined) => (compare === undefined ? {} : { compare })

export const GroundTruthPageNoDeps = GroundTruthPageDef.make({
  init: () => ({ hovered: null, focused: null, scrollSeq: 0, revealSeq: 0, zoom: 1, page: 1, labels: true }),
  update: {
    HoveredField: ($, { path }) => $.evolve({ hovered: path }),
    ClickedField: ($, { path }) => {
      const box = detailOf($.queries.detail)?.truth.boxes[path] ?? null
      return $.evolve({
        focused: path,
        scrollSeq: (n) => n + 1,
        page: (p) => box?.page ?? p,
        zoom: (z) => zoomFor(z, box?.box ?? null)
      })
    },
    ClickedBox: ($, { path }) => $.evolve({ focused: path, revealSeq: (n) => n + 1 }),
    ClickedZoom: ($, { zoom }) => $.evolve({ zoom: clampZoom(zoom) }),
    ClickedPage: ($, { page }) => $.evolve({ page, focused: null }),
    ToggledLabels: ($) => $.evolve({ labels: (l) => !l }),
    SelectedComparison: ($, { source }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { compare: source }).pipe(Command.asNoop)),
    PressedNext: ($) => {
      const next = detailOf($.queries.detail)?.next ?? null
      return next === null
        ? $.model
        : $.run(
            Navigation.GroundTruthDocument.push({
              params: { id: next },
              search: searchOf($.props.route.search.compare)
            }).pipe(Command.asNoop)
          )
    },
    PressedPrevious: ($) => {
      const previous = detailOf($.queries.detail)?.previous ?? null
      return previous === null
        ? $.model
        : $.run(
            Navigation.GroundTruthDocument.push({
              params: { id: previous },
              search: searchOf($.props.route.search.compare)
            }).pipe(Command.asNoop)
          )
    }
  },
  subscriptions: () => [
    HtmlSubscription.keySequences([
      { key: "j", message: GroundTruthPageMessage.PressedNext() },
      { key: "k", message: GroundTruthPageMessage.PressedPrevious() }
    ])
  ],
  head: ({ props }) => [Head.title(`${props.route.params.id} · Ground truth`)],
  view: (h, model) => {
    const { result, stale } = withPrevious(h.queries.detail)
    const compare = h.props.route.search.compare
    return AsyncResult.match(result, {
      onInitial: () => h.section.class("page").children(h.div.class("card", "empty").children("Loading the document…")),
      onFailure: (failure) =>
        h.section.class("page").children(
          h.div
            .class("card", "empty", "error")
            .attr("role", "alert")
            .children(
              Option.exists(AsyncResult.error(failure), (e) => e._tag === "GroundTruthNotFound")
                ? "This document is not in the dataset."
                : "The document couldn't be loaded.",
              " ",
              h.a.attr("href", AppRoute.GroundTruth.href()).children("Back to the dataset")
            )
        ),
      onSuccess: ({ value: detail }) => {
        const analysis = analyse(detail, selectedComparison(detail, compare))
        const values = detail.truth.values
        return h.section.class("page", "claim-page", "gt-page").children(
          stale && ConnectionLost(h),
          header(h, detail, compare),
          h.div.class("claim-grid").children(
            viewer(h, detail, model, analysis),
            h.div
              .class("claim-side")
              .onMount(RevealField({ path: model.focused, seq: model.revealSeq }))
              .children(
                compareCard(h, detail, analysis, compare),
                documentCard(h, detail, analysis),
                values === null
                  ? h.section
                      .class("card", "empty")
                      .children(
                        `Not a claim (${documentTypeLabels[detail.truth.documentType].toLowerCase()}): no values or rules; a person triages it.`
                      )
                  : [fieldsCard(h, detail, model, values, analysis), rulesCard(h, detail, analysis)]
              )
          )
        )
      }
    })
  }
})

export const GroundTruthPage = GroundTruthPageNoDeps.pipe(
  Component.provide(GetGroundTruth.layer.pipe(Layer.provide(ClaimsClient.layer)))
)
