/**
 * One dataset document: the original page with the ground-truth boxes, the
 * expected values, rule results and decision (editable when the server runs
 * with LABEL_EDITING=true), and an error-analysis view against any eval run
 * that scored this document: its located boxes drawn next to the truth's, and
 * every value, box, rule and decision that disagrees marked.
 *
 * Keys: j / k next and previous document, c confirm (not while typing).
 */
import {
  type Comparison,
  type DecisionOutcome,
  DecisionOutcome as DecisionOutcomeSchema,
  type DocumentType,
  DocumentType as DocumentTypeSchema,
  type ExpectedRules,
  emptyClaim,
  type FieldChange,
  fieldGroups,
  fieldLabel,
  fieldPaths,
  type GroundTruth,
  type GroundTruthDetail,
  getFieldValue,
  groundTruthPagePath,
  isClaimDocument,
  type ReviewEntry,
  type RuleId,
  type RuleStatus,
  RuleStatus as RuleStatusSchema,
  ruleIds,
  ruleTitles,
  type SaveGroundTruth as SavePayload,
  setFieldValue,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { ConfirmGroundTruth, SaveGroundTruth } from "../../claims/commands/GroundTruthCommands.ts"
import { GetGroundTruth } from "../../claims/queries/GetGroundTruth.ts"
import { ListGroundTruth } from "../../claims/queries/ListGroundTruth.ts"
import { ClaimsClient } from "../../claims/services/ClaimsClient.ts"
import {
  type BoxStatus,
  compareField,
  extraPartPaths,
  type FieldComparison,
  isNumericField
} from "../../components/compare.ts"
import { decisionLabels, ruleStatusLabels, when } from "../../components/format.ts"
import { Icon } from "../../components/Icon.ts"
import { clampZoom, PageViewer, RevealField, type ViewerBox, zoomFor } from "../../components/PageViewer.ts"
import { ConnectionLost, withPrevious } from "../../components/Stale.ts"
import { AppRoute } from "../../routes.ts"
import { documentTypeLabels, documentTypes, languageLabel, layoutLabels } from "./labels.ts"

const DocumentRoute = AppRoute.subset(["GroundTruthDocument"])
const Navigation = Router.navigable(AppRoute)

const Notice = Schema.NullOr(Schema.Struct({ tone: Schema.Literals(["ok", "bad"]), text: Schema.String }))

export const GroundTruthPageMessage = UiSchema.TaggedEnum({
  HoveredField: { path: Schema.NullOr(Schema.String) },
  ClickedField: { path: Schema.String },
  ClickedBox: { path: Schema.String },
  ClickedZoom: { zoom: Schema.Number },
  ClickedPage: { page: Schema.Number },
  ToggledLabels: {},
  SelectedComparison: { source: Schema.String },
  /** `key`: "documentType", "expectedDecision", "rule.R1" … or "values.<field path>". */
  EditedValue: { key: Schema.String, text: Schema.String },
  ClickedDiscard: {},
  ClickedSave: {},
  ClickedConfirm: {},
  PressedNext: {},
  PressedPrevious: {},
  PressedConfirm: {},
  SucceededReview: { text: Schema.String },
  FailedReview: { text: Schema.String },
  ClickedDismissNotice: {}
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
    labels: Schema.Boolean,
    /** Draft texts by key; a key equal to the truth's text is no change. */
    edits: Schema.Record(Schema.String, Schema.String),
    notice: Notice
  }),
  message: GroundTruthPageMessage,
  queries: {
    detail: {
      query: GetGroundTruth,
      args: ({ props }) => ({ params: { id: props.route.params.id } }),
      dropPrevious: true
    }
  },
  restore: (model) => ({ ...model, hovered: null, notice: null })
})

type Model = typeof GroundTruthPageDef.model.Type
type Edits = Model["edits"]

// ---------------------------------------------------------------------------
// The draft: the truth with the edits applied

const allUnknown: ExpectedRules = {
  R1: "unknown",
  R2: "unknown",
  R3: "unknown",
  R4: "unknown",
  R5: "unknown",
  R6: "unknown",
  R7: "unknown"
}

const textOf = (v: string | number | null | undefined) => (v === null || v === undefined ? "" : String(v))

/** The truth's text for an edit key. */
const originalText = (truth: GroundTruth, key: string): string => {
  if (key === "documentType") return truth.documentType
  if (key === "expectedDecision") return truth.expectedDecision ?? ""
  if (key.startsWith("rule.")) return truth.expectedRules?.[key.slice(5) as RuleId] ?? "unknown"
  if (key.startsWith("values.")) return truth.values === null ? "" : textOf(getFieldValue(truth.values, key.slice(7)))
  return ""
}

const textFor = (truth: GroundTruth, edits: Edits, key: string) => edits[key] ?? originalText(truth, key)

/** A numeric draft that isn't a number. */
const invalidNumber = (path: string, text: string) =>
  isNumericField(path) &&
  text.trim() !== "" &&
  !Number.isFinite(Number(text.trim().replace(/\s/g, "").replace(",", ".")))

/** The draft text as a value: numbers for amounts and hours, null when empty. */
const draftValue = (path: string, text: string): string | number | null => {
  const t = text.trim()
  if (t === "") return null
  if (isNumericField(path)) return Number(t.replace(/\s/g, "").replace(",", "."))
  return path === "submitterLanguage" ? t.toLowerCase() : t
}

interface Draft {
  readonly payload: SavePayload
  readonly changes: ReadonlyArray<FieldChange>
  readonly invalid: ReadonlyArray<string>
}

const draftOf = (truth: GroundTruth, edits: Edits): Draft => {
  const documentType = textFor(truth, edits, "documentType") as DocumentType
  const claim = isClaimDocument(documentType)
  let values: WarrantyClaim | null = claim ? (truth.values ?? emptyClaim) : null
  const invalid: Array<string> = []
  if (values !== null) {
    for (const [key, text] of Object.entries(edits)) {
      if (!key.startsWith("values.") || text === originalText(truth, key)) continue
      const path = key.slice(7)
      if (invalidNumber(path, text)) invalid.push(path)
      else values = setFieldValue(values, path, draftValue(path, text))
    }
  }
  const expectedRules: ExpectedRules | null = claim
    ? (Object.fromEntries(
        ruleIds.map((r) => [r, textFor(truth, edits, `rule.${r}`) as RuleStatus])
      ) as unknown as ExpectedRules)
    : null
  const decisionText = textFor(truth, edits, "expectedDecision")
  const expectedDecision: DecisionOutcome | null = claim
    ? Schema.is(DecisionOutcomeSchema)(decisionText)
      ? decisionText
      : "review"
    : null
  const changes: Array<FieldChange> = [
    ...(documentType !== truth.documentType
      ? [{ path: "documentType", before: truth.documentType, after: documentType }]
      : []),
    ...[...new Set([...(truth.values ? fieldPaths(truth.values) : []), ...(values ? fieldPaths(values) : [])])].flatMap(
      (path) => {
        const before = truth.values === null ? null : getFieldValue(truth.values, path)
        const after = values === null ? null : getFieldValue(values, path)
        return before === after ? [] : [{ path: `values.${path}`, before, after }]
      }
    ),
    ...ruleIds.flatMap((r) => {
      const before = truth.expectedRules?.[r] ?? null
      const after = expectedRules?.[r] ?? null
      return before === after ? [] : [{ path: `expectedRules.${r}`, before, after }]
    }),
    ...(truth.expectedDecision !== expectedDecision
      ? [{ path: "expectedDecision", before: truth.expectedDecision, after: expectedDecision }]
      : [])
  ]
  return {
    payload: { documentType, values, expectedRules: claim ? (expectedRules ?? allUnknown) : null, expectedDecision },
    changes,
    invalid
  }
}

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

const analyse = (detail: GroundTruthDetail, values: WarrantyClaim | null, run: Comparison | null): Analysis | null => {
  if (run === null) return null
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

// ---------------------------------------------------------------------------
// Fragments

const viewer = GroundTruthPageDef.fragment((h, detail: GroundTruthDetail, model: Model, analysis: Analysis | null) => {
  const pageCount = detail.pages.length
  const page = Math.min(Math.max(1, model.page), Math.max(1, pageCount))
  const info = detail.pages[page - 1]
  const truthBoxes = Object.entries(detail.truth.boxes).filter(([, b]) => b.page === page)
  // Fields that share one box (company and installer, say) get one label.
  const sameBox = new Map<string, Array<string>>()
  for (const [path, b] of truthBoxes) {
    const k = `${b.box.x},${b.box.y},${b.box.width},${b.box.height}`
    sameBox.set(k, [...(sameBox.get(k) ?? []), path])
  }
  const labelFor = (path: string, b: (typeof truthBoxes)[number][1]) => {
    const group = sameBox.get(`${b.box.x},${b.box.y},${b.box.width},${b.box.height}`) ?? [path]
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

const fieldInput = GroundTruthPageDef.fragment(
  (h, path: string, text: string, editable: boolean, invalid: boolean, label: string) => {
    const key = `values.${path}`
    const id = `gt-input-${path.replaceAll(".", "-")}`
    const common = {
      id,
      "aria-label": label,
      "data-testid": `input-${path}`
    }
    if (path === "submitterLanguage")
      return h.select
        .class("gt-input")
        .attrs(common)
        .disabled(!editable)
        .value(text)
        .on("change", ({ value }) => GroundTruthPageMessage.EditedValue({ key, text: value }))
        .on("focus", GroundTruthPageMessage.ClickedField({ path }))
        .children(
          h.option.attr("value", "").children("—"),
          h.option.attr("value", "nl").children("NL"),
          h.option.attr("value", "fr").children("FR"),
          h.option.attr("value", "en").children("EN")
        )
    return h.input
      .class("gt-input", invalid && "is-invalid")
      .attrs({
        ...common,
        type: path === "installDate" || path === "failureDate" ? "date" : "text",
        inputmode: isNumericField(path) ? "decimal" : undefined,
        autocomplete: "off",
        spellcheck: "false",
        placeholder: "—",
        readonly: editable ? undefined : "",
        "aria-invalid": invalid ? "true" : undefined
      })
      .value(text)
      .on("input", ({ value }) => GroundTruthPageMessage.EditedValue({ key, text: value }))
      .on("focus", GroundTruthPageMessage.ClickedField({ path }))
  }
)

const fieldRow = GroundTruthPageDef.fragment(
  (h, detail: GroundTruthDetail, model: Model, path: string, analysis: Analysis | null, extra: boolean) => {
    const truth = detail.truth
    const editable = detail.labelEditing && !extra
    const text = extra ? "" : textFor(truth, model.edits, `values.${path}`)
    const edited = !extra && text !== originalText(truth, `values.${path}`)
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
        f?.box._tag === "miss" && "has-box-miss",
        edited && "is-edited"
      )
      .attrs({ "data-path": path })
      .on("pointerenter", GroundTruthPageMessage.HoveredField({ path }))
      .on("pointerleave", GroundTruthPageMessage.HoveredField({ path: null }))
      .children(
        h.button
          .class("gt-field-name", box === undefined && "no-source")
          .attrs({
            type: "button",
            title: box === undefined ? "Not on the page" : `Show ${label} on the page`
          })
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
          ? h.span.class("gt-extra", "muted").children("not in the truth")
          : fieldInput(h, path, text, editable, invalidNumber(path, text), label),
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
        h.p
          .class("card-hint")
          .children(
            detail.labelEditing
              ? "Click a field name to find it on the page. Edit a value, then Save changes; Confirm when everything is right."
              : "Click a field name to find it on the page."
          ),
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

const ruleSelect = GroundTruthPageDef.fragment((h, rule: RuleId, text: string, editable: boolean) =>
  h.select
    .class("gt-input", "gt-rule-select", `rule-${text}`)
    .attrs({ "aria-label": `Expected ${rule}`, "data-testid": `rule-${rule}` })
    .disabled(!editable)
    .value(text)
    .on("change", ({ value }) => GroundTruthPageMessage.EditedValue({ key: `rule.${rule}`, text: value }))
    .children(RuleStatusSchema.literals.map((s) => h.option.key(s).attr("value", s).children(ruleStatusLabels[s])))
)

const rulesCard = GroundTruthPageDef.fragment(
  (h, detail: GroundTruthDetail, model: Model, analysis: Analysis | null) => {
    const ran = analysis?.run.kind === "strategy" ? analysis.run : null
    const ranRules = new Map((ran?.rules ?? []).map((r) => [r.rule, r.status]))
    const rows = ruleIds.map((rule) => {
      const text = textFor(detail.truth, model.edits, `rule.${rule}`)
      const got = ranRules.get(rule)
      const mismatch = got !== undefined && got !== text
      return { rule, text, got, mismatch }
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
          rows.map(({ rule, text, got, mismatch }) =>
            h.li
              .key(rule)
              .class("gt-rule", mismatch && "has-value-mismatch")
              .attr("data-rule", rule)
              .children(
                h.span.class("gt-rule-title").children(h.strong(rule), " ", ruleTitles[rule]),
                ruleSelect(h, rule, text, detail.labelEditing),
                ran !== null &&
                  h.span
                    .class("gt-compared-value", mismatch ? "is-mismatch" : "is-match")
                    .children(
                      got === undefined
                        ? h.span.class("muted").children("—")
                        : [
                            `${shortSource(ran)}: ${ruleStatusLabels[got as RuleStatus] ?? got}`,
                            mismatch ? h.span.class("chip", "chip-bad").children("differs") : Icon(h, "check")
                          ]
                    )
              )
          )
        )
      )
  }
)

const documentCard = GroundTruthPageDef.fragment(
  (h, detail: GroundTruthDetail, draft: Draft, analysis: Analysis | null) => {
    const t = detail.truth
    const type = draft.payload.documentType
    const decision = draft.payload.expectedDecision
    const ran = analysis?.run.kind === "strategy" ? analysis.run : null
    const expectedOutcome = decision ?? "closed"
    const typeMismatch = ran !== null && ran.predictedType !== null && ran.predictedType !== type
    const decisionMismatch = ran !== null && ran.decision !== null && ran.decision !== expectedOutcome
    const d = t.degradation
    return h.section
      .class("card")
      .attr("aria-labelledby", "gt-doc-title")
      .children(
        h.div.class("card-head").children(h.h2.id("gt-doc-title").children("Document")),
        h.div.class("gt-doc-grid").children(
          h.label.class("gt-doc-field", typeMismatch && "has-value-mismatch").children(
            h.span.class("field-label").children("Document type"),
            h.select
              .class("gt-input")
              .attrs({ "data-testid": "document-type" })
              .disabled(!detail.labelEditing)
              .value(type)
              .on("change", ({ value }) =>
                GroundTruthPageMessage.EditedValue({
                  key: "documentType",
                  text: Schema.is(DocumentTypeSchema)(value) ? value : t.documentType
                })
              )
              .children(documentTypes.map((dt) => h.option.key(dt).attr("value", dt).children(documentTypeLabels[dt]))),
            ran !== null &&
              ran.predictedType !== null &&
              h.span
                .class("gt-compared-value", typeMismatch ? "is-mismatch" : "is-match")
                .children(
                  `${shortSource(ran)}: ${documentTypeLabels[ran.predictedType as DocumentType] ?? ran.predictedType}`,
                  typeMismatch ? h.span.class("chip", "chip-bad").children("differs") : Icon(h, "check")
                )
          ),
          h.label.class("gt-doc-field", decisionMismatch && "has-value-mismatch").children(
            h.span.class("field-label").children("Expected decision"),
            decision === null
              ? h.span.class("muted", "gt-static").children("Not a claim: closed without a decision")
              : h.select
                  .class("gt-input")
                  .attrs({ "data-testid": "expected-decision" })
                  .disabled(!detail.labelEditing)
                  .value(decision)
                  .on("change", ({ value }) =>
                    GroundTruthPageMessage.EditedValue({ key: "expectedDecision", text: value })
                  )
                  .children(
                    DecisionOutcomeSchema.literals.map((o) =>
                      h.option.key(o).attr("value", o).children(decisionLabels[o])
                    )
                  ),
            ran !== null &&
              ran.decision !== null &&
              h.span
                .class("gt-compared-value", decisionMismatch ? "is-mismatch" : "is-match")
                .attr("data-testid", "compared-decision")
                .children(
                  `${shortSource(ran)}: ${decisionLabels[ran.decision as DecisionOutcome] ?? (ran.decision === "closed" ? "Not a claim" : ran.decision)}`,
                  decisionMismatch ? h.span.class("chip", "chip-bad").children("differs") : Icon(h, "check")
                )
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
                h.dd(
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
                ),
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
  }
)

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
                    .class("chip", analysis!.valueMismatches > 0 ? "chip-bad" : "chip-ok")
                    .children(
                      `${analysis!.valueMismatches} value mismatch${analysis!.valueMismatches === 1 ? "" : "es"}`
                    ),
                h.span
                  .class("chip", analysis!.boxMisses > 0 ? "chip-warn" : "chip-ok")
                  .children(`${analysis!.boxMisses} box miss${analysis!.boxMisses === 1 ? "" : "es"} (IoU < 0.5)`)
              )
          )
      )
  }
)

const changeText = (c: FieldChange) => {
  const show = (v: unknown) => (v === null || v === undefined || v === "" ? "empty" : String(v))
  const label =
    c.path === "documentType"
      ? "Document type"
      : c.path === "expectedDecision"
        ? "Expected decision"
        : c.path.startsWith("expectedRules.")
          ? `Expected ${c.path.slice(14)}`
          : fieldLabel(c.path.replace(/^values\./, ""))
  return `${label}: ${show(c.before)} → ${show(c.after)}`
}

const historyCard = GroundTruthPageDef.fragment((h, history: ReadonlyArray<ReviewEntry>) =>
  h.section
    .class("card")
    .attrs({ "aria-labelledby": "gt-history-title", "data-testid": "history" })
    .children(
      h.div.class("card-head").children(h.h2.id("gt-history-title").children("Review history")),
      history.length === 0
        ? h.p.class("muted").children("Not reviewed yet.")
        : h.ol.class("gt-history").children(
            [...history].reverse().map((e, i) =>
              h.li
                .key(`${e.at}-${i}`)
                .class("gt-history-entry")
                .children(
                  h.div
                    .class("gt-history-head")
                    .children(
                      h.span
                        .class("chip", e.action === "edit" ? "chip-accent" : "chip-ok")
                        .children(e.action === "edit" ? "edited" : "confirmed"),
                      h.span.class("muted").children(when(e.at))
                    ),
                  e.changes.length > 0 &&
                    h.ul
                      .class("gt-changes")
                      .children(e.changes.map((c, j) => h.li.key(String(j)).children(changeText(c))))
                )
            )
          )
    )
)

const header = GroundTruthPageDef.fragment(
  (h, detail: GroundTruthDetail, draft: Draft, compare: string | undefined) => {
    const t = detail.truth
    const busy = h.isRunning(SaveGroundTruth) || h.isRunning(ConfirmGroundTruth)
    const dirty = draft.changes.length > 0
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
              h.span(documentTypeLabels[draft.payload.documentType]),
              h.span(layoutLabels[t.layout]),
              h.span(languageLabel(t.templateLanguage, t.fillLanguage)),
              t.degradation !== null && h.span.class("chip", "chip-warn").children("degraded")
            ),
          h.div
            .class("claim-status")
            .children(
              detail.reviewed
                ? h.span
                    .class("state-pill", "tone-pill-ok")
                    .attr("data-testid", "review-state")
                    .children(Icon(h, "check"), "Reviewed")
                : h.span
                    .class("state-pill", "tone-pill-muted")
                    .attr("data-testid", "review-state")
                    .children("Not reviewed"),
              detail.reviewedAt !== null && h.span.class("sub").children(`reviewed ${when(detail.reviewedAt)}`),
              !detail.labelEditing &&
                h.span
                  .class("chip", "chip-muted")
                  .attrs({ "data-testid": "read-only", title: "Start with pnpm label to edit" })
                  .children("read-only")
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
        detail.labelEditing &&
          h.div
            .class("action-buttons")
            .attrs({ role: "group", "aria-label": "Review" })
            .children(
              dirty &&
                h.button
                  .class("button", "button-quiet")
                  .attr("type", "button")
                  .disabled(busy)
                  .on("click", GroundTruthPageMessage.ClickedDiscard())
                  .children("Discard"),
              h.button
                .class("button", dirty ? "button-primary" : "button")
                .attrs({
                  type: "button",
                  title: draft.invalid.length > 0 ? `Fix: ${draft.invalid.map(fieldLabel).join(", ")}` : undefined
                })
                .disabled(busy || !dirty || draft.invalid.length > 0)
                .on("click", GroundTruthPageMessage.ClickedSave())
                .children(
                  h.isRunning(SaveGroundTruth)
                    ? "Saving…"
                    : dirty
                      ? `Save changes (${draft.changes.length})`
                      : "Save changes"
                ),
              h.button
                .class("button", dirty ? "button" : "button-primary")
                .attrs({ type: "button", title: "The labels are right as they are (c)", "aria-keyshortcuts": "c" })
                .disabled(busy || dirty)
                .on("click", GroundTruthPageMessage.ClickedConfirm())
                .children(Icon(h, "check"), h.isRunning(ConfirmGroundTruth) ? "Confirming…" : "Confirm")
            ),
        h.span
          .class("sub", "action-hint")
          .children(detail.labelEditing ? "j / k next / previous · c confirm" : "j / k next / previous")
      )
    )
  }
)

// ---------------------------------------------------------------------------

const reviewError = (error: { readonly _tag: string; readonly message?: string }) =>
  (error._tag === "LabelEditingDisabled" || error._tag === "InvalidGroundTruth") && error.message !== undefined
    ? error.message
    : error._tag === "GroundTruthNotFound"
      ? "This document is not in the dataset."
      : "The request didn't reach the server. Try again."

const detailOf = (result: AsyncResult.AsyncResult<GroundTruthDetail, unknown>) =>
  Option.getOrNull(AsyncResult.value(result))

const searchOf = (compare: string | undefined) => (compare === undefined ? {} : { compare })

const unsaved = "There are unsaved changes: save or discard them first."

const runConfirm = (id: string) =>
  ConfirmGroundTruth.make({ params: { id } }).pipe(
    Command.match({
      onSuccess: () =>
        GroundTruthPageMessage.SucceededReview({ text: "Confirmed: the labels are right. j for the next document." }),
      onFailure: (error) => GroundTruthPageMessage.FailedReview({ text: reviewError(error) })
    })
  )

export const GroundTruthPageNoDeps = GroundTruthPageDef.make({
  init: () => ({
    hovered: null,
    focused: null,
    scrollSeq: 0,
    revealSeq: 0,
    zoom: 1,
    page: 1,
    labels: true,
    edits: {},
    notice: null
  }),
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
    EditedValue: ($, { key, text }) => {
      const detail = detailOf($.queries.detail)
      if (detail === null || !detail.labelEditing) return $.model
      const { [key]: _, ...rest } = $.model.edits
      return $.evolve({ edits: text === originalText(detail.truth, key) ? rest : { ...rest, [key]: text } })
    },
    ClickedDiscard: ($) => $.evolve({ edits: {}, notice: null }),
    ClickedSave: ($) => {
      const detail = detailOf($.queries.detail)
      if (detail === null) return $.model
      const draft = draftOf(detail.truth, $.model.edits)
      if (draft.changes.length === 0 || draft.invalid.length > 0) return $.model
      const n = draft.changes.length
      return $.evolve({ notice: null }).run(
        SaveGroundTruth.make({ params: { id: $.props.route.params.id }, payload: draft.payload }).pipe(
          Command.match({
            onSuccess: () =>
              GroundTruthPageMessage.SucceededReview({
                text: `Saved ${n} change${n === 1 ? "" : "s"}; the document is marked reviewed.`
              }),
            onFailure: (error) => GroundTruthPageMessage.FailedReview({ text: reviewError(error) })
          })
        )
      )
    },
    ClickedConfirm: ($) => $.evolve({ notice: null }).run(runConfirm($.props.route.params.id)),
    PressedConfirm: ($) => {
      const detail = detailOf($.queries.detail)
      if (detail === null || !detail.labelEditing) return $.model
      if (draftOf(detail.truth, $.model.edits).changes.length > 0)
        return $.evolve({ notice: { tone: "bad", text: unsaved } })
      return $.evolve({ notice: null }).run(runConfirm($.props.route.params.id))
    },
    PressedNext: ($) => {
      const detail = detailOf($.queries.detail)
      if (detail === null) return $.model
      if (draftOf(detail.truth, $.model.edits).changes.length > 0)
        return $.evolve({ notice: { tone: "bad", text: unsaved } })
      if (detail.next === null) return $.evolve({ notice: { tone: "ok", text: "This is the last document." } })
      return $.run(
        Navigation.GroundTruthDocument.push({
          params: { id: detail.next },
          search: searchOf($.props.route.search.compare)
        }).pipe(Command.asNoop)
      )
    },
    PressedPrevious: ($) => {
      const detail = detailOf($.queries.detail)
      if (detail === null) return $.model
      if (draftOf(detail.truth, $.model.edits).changes.length > 0)
        return $.evolve({ notice: { tone: "bad", text: unsaved } })
      if (detail.previous === null) return $.evolve({ notice: { tone: "ok", text: "This is the first document." } })
      return $.run(
        Navigation.GroundTruthDocument.push({
          params: { id: detail.previous },
          search: searchOf($.props.route.search.compare)
        }).pipe(Command.asNoop)
      )
    },
    SucceededReview: ($, { text }) => $.evolve({ edits: {}, notice: { tone: "ok", text } }),
    FailedReview: ($, { text }) => $.evolve({ notice: { tone: "bad", text } }),
    ClickedDismissNotice: ($) => $.evolve({ notice: null })
  },
  subscriptions: ({ queries }) => {
    const detail = detailOf(queries.detail)
    return [
      HtmlSubscription.keySequences([
        { key: "j", message: GroundTruthPageMessage.PressedNext() },
        { key: "k", message: GroundTruthPageMessage.PressedPrevious() },
        ...(detail?.labelEditing === true ? [{ key: "c", message: GroundTruthPageMessage.PressedConfirm() }] : [])
      ])
    ]
  },
  head: ({ props }) => [Head.title(`${props.route.params.id} · Ground truth`)],
  view: (h, model) => {
    const { result, stale } = withPrevious(h.queries.detail)
    const compare = h.props.route.search.compare
    const notice =
      model.notice !== null &&
      h.div
        .class("notice", `notice-${model.notice.tone}`)
        .attrs({ "data-testid": "notice" })
        .children(
          Icon(h, model.notice.tone === "ok" ? "check" : "alert"),
          h.span(model.notice.text),
          h.button
            .class("icon-button", "icon-button-ghost")
            .attrs({ type: "button", "aria-label": "Dismiss" })
            .on("click", GroundTruthPageMessage.ClickedDismissNotice())
            .children(Icon(h, "x"))
        )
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
        const draft = draftOf(detail.truth, model.edits)
        const analysis = analyse(detail, draft.payload.values, selectedComparison(detail, compare))
        return h.section.class("page", "claim-page", "gt-page").children(
          stale && ConnectionLost(h),
          header(h, detail, draft, compare),
          h.div
            .class("live-region")
            .attr("role", "status")
            .children(model.notice?.tone === "ok" && notice),
          h.div
            .class("live-region")
            .attr("role", "alert")
            .children(model.notice?.tone === "bad" && notice),
          h.div.class("claim-grid").children(
            viewer(h, detail, model, analysis),
            h.div
              .class("claim-side")
              .onMount(RevealField({ path: model.focused, seq: model.revealSeq }))
              .children(
                compareCard(h, detail, analysis, compare),
                documentCard(h, detail, draft, analysis),
                draft.payload.values === null
                  ? h.section
                      .class("card", "empty")
                      .children(
                        `Not a claim (${documentTypeLabels[draft.payload.documentType].toLowerCase()}): no values, rules or decision.`
                      )
                  : [
                      fieldsCard(h, detail, model, draft.payload.values, analysis),
                      rulesCard(h, detail, model, analysis)
                    ],
                historyCard(h, detail.history)
              )
          )
        )
      }
    })
  }
})

export const GroundTruthPage = GroundTruthPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetGroundTruth.layer, ListGroundTruth.layer, SaveGroundTruth.layer, ConfirmGroundTruth.layer).pipe(
      Layer.provide(ClaimsClient.layer)
    )
  )
)
