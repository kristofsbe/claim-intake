import {
  type BBox,
  type ClaimDetail,
  ClaimId,
  type Correction,
  canDecide,
  canEdit,
  type DecisionReason,
  defaultPolicy,
  displayName,
  type Extraction,
  fieldGroups,
  fieldLabel,
  getFieldValue,
  isClaimDocument,
  isDecisionState,
  pageImagePath,
  ReviewAction,
  type RuleResult,
  roleOf,
  ruleTitles,
  UserId
} from "@claim-intake/domain"
import { Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { ClaimsClient } from "../../ClaimsClient.ts"
import { CorrectField, DecideClaim, RevalidateClaim } from "../../claims/ClaimCommands.ts"
import { GetClaim } from "../../claims/GetClaim.ts"
import { ListClaims } from "../../claims/ListClaims.ts"
import { clockSubscription } from "../../components/Clock.ts"
import { Countdown } from "../../components/Countdown.ts"
import { isNumericField } from "../../components/compare.ts"
import {
  confidenceLevel,
  decisionLabels,
  documentTypeLabels,
  euros,
  fieldValueText,
  isProcessing,
  money,
  ruleStatusLabels,
  stateTone,
  when,
  workflowLabel
} from "../../components/format.ts"
import { Icon } from "../../components/Icon.ts"
import { clampZoom, PageViewer, RevealField, zoomFor } from "../../components/PageViewer.ts"
import { Preferences } from "../../components/Preferences.ts"
import { ConnectionLost, withPrevious } from "../../components/Stale.ts"
import { AppRoute } from "../../routes.ts"
import { Timeline } from "./Timeline.ts"

// ---------------------------------------------------------------------------
// The only DOM work on this page is in mounts: the viewer's `ScrollToBox` and
// `RevealField` (see PageViewer.ts), and focus Commands on these refs.

/** The inline editor's input, focused and selected when editing starts. */
const EditInput = Html.ref("ClaimPage.editInput", "input")
/** The inline editor's language picker, focused when editing the language starts. */
const EditSelect = Html.ref("ClaimPage.editSelect", "select")
/** The success or error notice, focused after a decision removes the action buttons. */
const NoticeBox = Html.ref("ClaimPage.notice", "div")
/** The edit button of the field edited last, to give focus back to. */
const EditButton = Html.ref("ClaimPage.editButton", "button")

// ---------------------------------------------------------------------------

const Dialog = Schema.NullOr(Schema.Literals(["reject", "request_info"]))
const Notice = Schema.NullOr(Schema.Struct({ tone: Schema.Literals(["ok", "bad"]), text: Schema.String }))
const Editing = Schema.NullOr(Schema.Struct({ path: Schema.String, draft: Schema.String }))

export const ClaimPageMessage = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Number },
  HoveredField: { path: Schema.NullOr(Schema.String) },
  ClickedField: { path: Schema.String },
  ClickedBox: { path: Schema.String },
  ClickedZoom: { zoom: Schema.Number },
  ClickedPage: { page: Schema.Number },
  ClickedAction: { action: ReviewAction },
  UpdatedReason: { reason: Schema.String },
  SubmittedReasonForm: {},
  CancelledDialog: {},
  SucceededDecide: { text: Schema.String },
  FailedDecide: { user: UserId, text: Schema.String },
  ClickedEditField: { path: Schema.String, draft: Schema.String },
  UpdatedDraft: { draft: Schema.String },
  SubmittedFieldForm: {},
  CancelledEdit: {},
  SucceededCorrect: { path: Schema.String },
  FailedCorrect: { path: Schema.String, text: Schema.String },
  ClickedRevalidate: {},
  SucceededRevalidate: { text: Schema.String },
  FailedRevalidate: { text: Schema.String },
  ClickedDismissNotice: {},
  ClickedDismissActionError: {}
})

const ClaimPageDef = Html.component({
  name: "ClaimPage",
  props: Schema.Struct({ id: ClaimId }),
  model: Schema.Struct({
    now: Schema.Number,
    hovered: Schema.NullOr(Schema.String),
    focused: Schema.NullOr(Schema.String),
    /** Bumped on every field click, so clicking the same field scrolls again. */
    scrollSeq: Schema.Number,
    revealSeq: Schema.Number,
    zoom: Schema.Number,
    page: Schema.Number,
    dialog: Dialog,
    reason: Schema.String,
    notice: Notice,
    /** A refused decision (four-eyes, wrong state), shown under the actions while the same user acts. */
    actionError: Schema.NullOr(Schema.Struct({ user: UserId, text: Schema.String })),
    editing: Editing,
    returnFocus: Schema.NullOr(Schema.String),
    fieldError: Schema.NullOr(Schema.Struct({ path: Schema.String, text: Schema.String }))
  }),
  message: ClaimPageMessage,
  queries: {
    claim: { query: GetClaim, args: ({ props }) => ({ params: { id: props.id } }), dropPrevious: true }
  },
  reads: { preferences: Preferences },
  restore: (model) => ({
    ...model,
    dialog: null,
    notice: null,
    actionError: null,
    editing: null,
    fieldError: null,
    hovered: null,
    now: 0
  })
})

type Model = typeof ClaimPageDef.model.Type

const evidenceOf = (extraction: Extraction | null, path: string | null) =>
  path === null ? undefined : extraction?.evidence[path]

const boxOf = (extraction: Extraction | null, path: string | null): BBox | null =>
  evidenceOf(extraction, path)?.source?.box ?? null

/** The action buttons, in display order. */
const actionButtons: ReadonlyArray<{ readonly action: ReviewAction; readonly label: string; readonly style: string }> =
  [
    { action: "request_info", label: "Request info", style: "button-quiet" },
    { action: "reject", label: "Reject", style: "button-danger" },
    { action: "approve", label: "Approve", style: "button-primary" },
    { action: "process_as_claim", label: "Process as claim", style: "button-quiet" },
    { action: "not_a_claim", label: "Not a claim", style: "button-primary" }
  ]

/**
 * Whether the acting user may take this action now (the domain's rule, which
 * the API enforces too). Reasons are typed in the dialog afterwards, so the
 * check assumes one is given.
 */
const permission = (claim: ClaimDetail, user: UserId, action: ReviewAction) =>
  canDecide({
    state: claim.summary.state,
    action,
    actor: user,
    reason: "given in the dialog",
    firstApprovalBy: claim.firstApprovalBy
  })

const offeredActions = (claim: ClaimDetail, user: UserId) =>
  actionButtons.filter((b) => permission(claim, user, b.action)._tag === "Allowed")

/** What the acting user should know before deciding: why they can't, or what their approval does. */
const actionHint = (claim: ClaimDetail, user: UserId, offered: ReadonlyArray<unknown>): string => {
  const you = `Acting as ${displayName(user)} (${roleOf(user)})`
  const approve = permission(claim, user, "approve")
  if (offered.length === 0 && approve._tag === "Denied") return `${you}. ${approve.message}`
  if (claim.summary.state === "waiting_second_approval") return `${you}. Your approval closes the claim.`
  if (approve._tag === "Allowed" && claim.decision?.requiresSecondApproval === true)
    return `${you}. Approving starts four-eyes: a manager approves second.`
  return `${you}.`
}

const isDate = (path: string) => path === "installDate" || path === "failureDate"

/** The draft as the API value: numbers for amounts and hours, null when empty. */
const draftValue = (path: string, draft: string): string | number | null => {
  const text = draft.trim()
  if (text === "") return null
  if (isNumericField(path)) {
    const n = Number(text.replace(/\s/g, "").replace(",", "."))
    return Number.isFinite(n) ? n : text
  }
  return path === "submitterLanguage" ? text.toLowerCase() : text
}

// ---------------------------------------------------------------------------
// Fragments

const pageViewer = ClaimPageDef.fragment((h, claim: ClaimDetail, model: Model) => {
  const evidence = claim.extraction?.evidence ?? {}
  const pageCount = claim.pages.length
  const page = Math.min(Math.max(1, model.page), Math.max(1, pageCount))
  const info = claim.pages[page - 1]
  return PageViewer(h, {
    src: info === undefined ? null : pageImagePath(claim.summary.id, page),
    alt: `Page ${page} of ${claim.summary.fileName}`,
    size: info ?? null,
    page,
    pageCount,
    zoom: model.zoom,
    boxes: Object.entries(evidence).flatMap(([path, e]) =>
      e.source !== null && e.source.page === page
        ? [
            {
              key: path,
              path,
              box: e.source.box,
              classes: [
                `conf-${confidenceLevel(e.confidence)}`,
                model.hovered === path && "is-hovered",
                model.focused === path && "is-focused"
              ],
              title: fieldLabel(path),
              interactive: true
            }
          ]
        : []
    ),
    scrollTo: { box: boxOf(claim.extraction, model.focused), seq: model.scrollSeq },
    onZoom: (zoom) => ClaimPageMessage.ClickedZoom({ zoom }),
    onPage: (page) => ClaimPageMessage.ClickedPage({ page }),
    onHover: (path) => ClaimPageMessage.HoveredField({ path }),
    onClickBox: (path) => ClaimPageMessage.ClickedBox({ path })
  })
})

const fieldEditor = ClaimPageDef.fragment((h, path: string, model: Model, busy: boolean) => {
  const editing = model.editing!
  const label = fieldLabel(path)
  const error = model.fieldError?.path === path ? model.fieldError.text : null
  return h.form
    .class("field-edit")
    .attrs({ "aria-label": `Edit ${label}`, "data-path": path })
    .on("submit", ClaimPageMessage.SubmittedFieldForm())
    .children(
      h.label.class("field-label").attr("for", "field-edit-input").children(label),
      path === "submitterLanguage"
        ? h.select
            .ref(EditSelect)
            .attrs({ id: "field-edit-input" })
            .value(editing.draft)
            .on("change", ({ value }) => ClaimPageMessage.UpdatedDraft({ draft: value }))
            .on("keydown", ({ key }) => (key === "Escape" ? ClaimPageMessage.CancelledEdit() : undefined), {
              preventDefault: true
            })
            .children(
              h.option.attr("value", "").children("—"),
              h.option.attr("value", "nl").children("NL"),
              h.option.attr("value", "fr").children("FR"),
              h.option.attr("value", "en").children("EN")
            )
        : h.input
            .ref(EditInput)
            .attrs({
              id: "field-edit-input",
              type: isDate(path) ? "date" : "text",
              inputmode: isNumericField(path) ? "decimal" : undefined,
              autocomplete: "off",
              "aria-invalid": error === null ? undefined : "true",
              "aria-describedby": error === null ? undefined : "field-edit-error"
            })
            .value(editing.draft)
            .on("input", ({ value }) => ClaimPageMessage.UpdatedDraft({ draft: value }))
            .on("keydown", ({ key }) => (key === "Escape" ? ClaimPageMessage.CancelledEdit() : undefined), {
              preventDefault: true
            }),
      h.div.class("field-edit-actions").children(
        h.button
          .class("button", "button-small")
          .attr("type", "button")
          .on("click", ClaimPageMessage.CancelledEdit())
          .children("Cancel"),
        h.button
          .class("button", "button-primary", "button-small")
          .attr("type", "submit")
          .disabled(busy)
          .children(busy ? "Saving…" : "Save")
      ),
      error !== null && h.p.class("field-error").attrs({ id: "field-edit-error", role: "alert" }).children(error),
      h.p.class("field-edit-hint").children("Enter saves · Esc cancels · the rules run again after saving")
    )
})

const fieldRow = ClaimPageDef.fragment(
  (
    h,
    extraction: Extraction,
    rules: ReadonlyArray<RuleResult>,
    corrections: ReadonlyArray<Correction>,
    path: string,
    model: Model,
    editable: boolean
  ) => {
    if (model.editing?.path === path)
      return h.li.key(path).children(fieldEditor(h, path, model, h.isRunning(CorrectField)))
    const value = getFieldValue(extraction.values, path)
    const evidence = extraction.evidence[path]
    const related = rules.filter((r) => r.fields.includes(path))
    const level = evidence === undefined ? null : confidenceLevel(evidence.confidence)
    const correction = corrections.filter((c) => c.path === path).at(-1)
    const label = fieldLabel(path)
    // The dots and badges speak in colour; screen readers get the same in words.
    const spoken = [
      correction !== undefined && "corrected",
      evidence === undefined
        ? "not found on the page"
        : `confidence ${evidence.confidence.toFixed(2)}, ${level}${evidence.source === null ? ", not located on the page" : ""}`,
      ...related.map((r) => `${r.rule} ${ruleSpoken[r.status]}`)
    ]
      .filter(Boolean)
      .join("; ")
    return h.li
      .key(path)
      .class("field-row")
      .children(
        h.button
          .class(
            "field",
            model.hovered === path && "is-hovered",
            model.focused === path && "is-focused",
            evidence?.source == null && "no-source"
          )
          .attrs({ type: "button", "data-path": path })
          .on("pointerenter", ClaimPageMessage.HoveredField({ path }))
          .on("pointerleave", ClaimPageMessage.HoveredField({ path: null }))
          .on("click", ClaimPageMessage.ClickedField({ path }))
          .children(
            h.span.class("field-label").children(label),
            h.span.class("field-value", value === null && "muted").children(fieldValueText(path, value)),
            h.span.class("field-meta").children(
              correction !== undefined &&
                h.span
                  .class("chip", "chip-accent")
                  .attr("aria-hidden", "true")
                  .attr(
                    "title",
                    `Corrected by ${displayName(correction.actor)} ${when(correction.at)}: was ${correction.before ?? "empty"}`
                  )
                  .children("corrected"),
              related.map((r) =>
                h.span
                  .key(r.rule)
                  .class("rule-badge", `rule-${r.status}`)
                  .attrs({ title: `${r.rule} ${ruleTitles[r.rule]}: ${r.message}`, "aria-hidden": "true" })
                  .children(r.rule)
              ),
              level === null
                ? h.span.class("conf-dot", "conf-none").attrs({ title: "Not found on the page", "aria-hidden": "true" })
                : h.span.class("conf-dot", `conf-${level}`).attrs({
                    title: `Confidence ${evidence!.confidence.toFixed(2)}${evidence!.source === null ? " · not located on the page" : ""}`,
                    "aria-hidden": "true"
                  })
            ),
            h.span.class("visually-hidden").children(`, ${spoken}`)
          ),
        editable &&
          (model.returnFocus === path ? h.button.ref(EditButton) : h.button)
            .class("edit-button")
            .attrs({ type: "button", "aria-label": `Edit ${label}`, title: `Edit ${label}` })
            .on("click", ClaimPageMessage.ClickedEditField({ path, draft: value === null ? "" : String(value) }))
            .children(Icon(h, "pencil"))
      )
  }
)

const ruleSpoken = { pass: "passed", fail: "failed", unknown: "unknown" } as const

const fieldsPanel = ClaimPageDef.fragment((h, claim: ClaimDetail, extraction: Extraction, model: Model) => {
  const editable = canEdit(claim.summary.state)
  const threshold = defaultPolicy.fieldConfidenceThreshold.toFixed(2)
  const partPaths = extraction.values.parts.flatMap((line, i) =>
    line.partNumber === null && line.description === null && line.amount === null
      ? []
      : [`parts.${i}.partNumber`, `parts.${i}.description`, `parts.${i}.amount`]
  )
  const groups = [
    ...fieldGroups.map((g) => ({ title: g.title, paths: g.fields as ReadonlyArray<string> })),
    ...(partPaths.length > 0 ? [{ title: "Parts", paths: partPaths }] : [])
  ]
  return h.section
    .class("card")
    .attr("aria-labelledby", "fields-title")
    .children(
      h.div
        .class("card-head")
        .children(
          h.h2.id("fields-title").children("Extracted fields"),
          h.span
            .class("legend")
            .children(
              h.span.class("conf-dot", "conf-high"),
              "≥ 0.90",
              h.span.class("conf-dot", "conf-medium"),
              `≥ ${threshold}`,
              h.span.class("conf-dot", "conf-low"),
              `< ${threshold}`
            )
        ),
      editable &&
        h.p
          .class("card-hint")
          .children("Click a value to find it on the page. Use the pencil to correct it; the rules run again."),
      groups.map((g) =>
        h.div
          .key(g.title)
          .class("field-group")
          .children(
            h.h3(g.title),
            h.ul
              .class("fields")
              .children(
                g.paths.map((path) => fieldRow(h, extraction, claim.rules, claim.corrections, path, model, editable))
              )
          )
      )
    )
})

const ruleIcon = { pass: "check", fail: "x", unknown: "info" } as const

const rulesPanel = ClaimPageDef.fragment((h, claim: ClaimDetail) => {
  const rules = claim.rules
  const canRevalidate = canEdit(claim.summary.state) && claim.extraction !== null
  const busy = h.isRunning(RevalidateClaim)
  return h.section
    .class("card")
    .attr("aria-labelledby", "rules-title")
    .children(
      h.div.class("card-head").children(
        h.h2.id("rules-title").children("Rules"),
        h.div.class("card-head-meta").children(
          h.span.class("muted").children(`${rules.filter((r) => r.status === "pass").length} of ${rules.length} pass`),
          canRevalidate &&
            h.button
              .class("button", "button-small")
              .attrs({ type: "button", title: "Run R1–R7 and the decision again" })
              .disabled(busy)
              .on("click", ClaimPageMessage.ClickedRevalidate())
              .children(Icon(h, "refresh"), busy ? "Running…" : "Re-run validation")
        )
      ),
      h.ul.class("rules").children(
        rules.map((r) =>
          h.li
            .key(r.rule)
            .class("rule", `rule-${r.status}`)
            .children(
              h.span
                .class("rule-icon")
                .attrs({ role: "img", "aria-label": ruleStatusLabels[r.status] })
                .children(Icon(h, ruleIcon[r.status])),
              h.div(
                h.div.class("rule-title").children(h.strong(r.rule), " ", ruleTitles[r.rule]),
                h.div.class("rule-message").children(r.message),
                r.fields.length > 0 &&
                  h.div.class("rule-fields").children(
                    r.fields.map((f) =>
                      h.button
                        .key(f)
                        .class("link-chip")
                        .attr("type", "button")
                        .on("click", ClaimPageMessage.ClickedField({ path: f }))
                        .children(fieldLabel(f))
                    )
                  )
              )
            )
        )
      )
    )
})

const reasonCodeLabels: Record<DecisionReason["code"], string> = {
  rule_failed: "Rule failed",
  rule_unknown: "Rule unknown",
  out_of_warranty: "Out of warranty",
  missing_field: "Missing field",
  low_confidence: "Low confidence",
  low_document_confidence: "Low document confidence",
  amount_over_auto_limit: "Over auto limit",
  four_eyes_required: "Four eyes"
}

const decisionPanel = ClaimPageDef.fragment((h, claim: ClaimDetail) =>
  claim.decision === null
    ? null
    : h.section
        .class("card")
        .attr("aria-labelledby", "decision-title")
        .children(
          h.div
            .class("card-head")
            .children(
              h.h2.id("decision-title").children("Decision"),
              h.span
                .class("badge", `decision-${claim.decision.outcome}`)
                .children(decisionLabels[claim.decision.outcome])
            ),
          claim.decision.reasons.length === 0
            ? h.p
                .class("muted")
                .children(
                  `All rules pass and the amount is within the ${euros(defaultPolicy.autoApproveMaxAmount)} auto-approve limit.`
                )
            : h.ul.class("reasons").children(
                claim.decision.reasons.map((r, i) =>
                  h.li.key(String(i)).children(
                    h.span.class("chip", "chip-muted").children(reasonCodeLabels[r.code]),
                    h.span.class("reason-text").children(r.message),
                    r.subject !== null &&
                      claim.extraction !== null &&
                      r.subject in claim.extraction.evidence &&
                      h.button
                        .class("link-chip")
                        .attr("type", "button")
                        .on("click", ClaimPageMessage.ClickedField({ path: r.subject }))
                        .children(`Show ${fieldLabel(r.subject)}`)
                  )
                )
              ),
          claim.closeReason !== null && h.p.class("note").children(`Closed: ${claim.closeReason}`),
          claim.crmCaseId !== null && h.p.class("note").children(`CRM case ${claim.crmCaseId}`)
        )
)

const reasonDialog = ClaimPageDef.fragment((h, model: Model) =>
  h.dialog
    .class("dialog")
    .attrs({ "aria-labelledby": "reason-dialog-title" })
    .modal(model.dialog !== null)
    .on("cancel", ClaimPageMessage.CancelledDialog())
    .children(
      h.form.on("submit", ClaimPageMessage.SubmittedReasonForm()).children(
        h.h2
          .id("reason-dialog-title")
          .children(model.dialog === "reject" ? "Reject this claim?" : "Request information"),
        h.p
          .class("muted")
          .children(
            model.dialog === "reject"
              ? "The claimant is told why. This closes the claim."
              : "The claimant gets an email in their language; the claim waits for their reply."
          ),
        h.label.class("stack").children(
          h.span
            .class("label")
            .children(model.dialog === "reject" ? "Reason (required)" : "What do you need? (required)"),
          h.textarea
            .attrs({ rows: "4", required: "", "data-testid": "reason" })
            .value(model.reason)
            .on("input", ({ value }) => ClaimPageMessage.UpdatedReason({ reason: value }))
        ),
        h.div.class("dialog-actions").children(
          h.button
            .class("button")
            .attr("type", "button")
            .on("click", ClaimPageMessage.CancelledDialog())
            .children("Cancel"),
          h.button
            .class("button", model.dialog === "reject" ? "button-danger" : "button-primary")
            .attr("type", "submit")
            .disabled(model.reason.trim() === "" || h.isRunning(DecideClaim))
            .children(model.dialog === "reject" ? "Reject claim" : "Send request")
        )
      )
    )
)

const header = ClaimPageDef.fragment((h, claim: ClaimDetail, model: Model) => {
  const s = claim.summary
  const user = h.reads.preferences.user
  const busy = h.isRunning(DecideClaim)
  const waiting = isDecisionState(s.state)
  const offered = offeredActions(claim, user)
  return h.header.class("claim-head").children(
    h.div.class("claim-head-main").children(
      h.a.class("back").attr("href", AppRoute.Claims.href()).children(Icon(h, "chevronLeft"), "All claims"),
      h.h1(s.submitterName ?? s.fileName),
      h.div
        .class("claim-meta")
        .children(
          h.span.class("mono").children(s.id),
          h.span(s.fileName),
          h.span(`received ${when(s.receivedAt)}`),
          s.brand !== null && h.span(`${s.model ?? s.brand}`),
          s.totalAmount !== null && h.span.class("strong").children(money(s.totalAmount))
        ),
      h.div.class("claim-status").children(
        h.span
          .class("state-pill", `tone-pill-${stateTone(s)}`, isProcessing(s.state) && "is-processing")
          .attr("data-testid", "state")
          .children(workflowLabel(s, model.now)),
        s.flags.reminded && h.span.class("chip", "chip-warn").children("reminded"),
        s.flags.escalated && h.span.class("chip", "chip-bad").children("escalated"),
        s.flags.stale && h.span.class("chip", "chip-muted").children("stale"),
        waiting &&
          s.nextDeadline !== null &&
          s.nextDeadlineKind !== null &&
          Countdown(h, {
            key: `head-${s.nextDeadlineKind}-${s.nextDeadline}`,
            props: { deadline: s.nextDeadline, kind: s.nextDeadlineKind }
          }),
        s.assignee !== null &&
          s.state !== "closed" &&
          h.span.class("sub").children(`assigned to ${displayName(s.assignee)}`)
      )
    ),
    waiting &&
      h.div
        .class("actions")
        .attrs({ role: "group", "aria-label": "Review actions" })
        .children(
          offered.length > 0 &&
            h.div.class("action-buttons").children(
              offered.map((b) =>
                h.button
                  .key(b.action)
                  .class("button", b.style)
                  .attr("type", "button")
                  .disabled(busy)
                  .on("click", ClaimPageMessage.ClickedAction({ action: b.action }))
                  .children(b.label)
              )
            ),
          h.span.class("sub", "action-hint").children(actionHint(claim, user, offered)),
          model.actionError !== null &&
            model.actionError.user === user &&
            h.div
              .class("action-error")
              .attrs({ role: "alert", "data-testid": "action-error" })
              .children(
                Icon(h, "alert"),
                h.span(model.actionError.text),
                h.button
                  .class("icon-button", "icon-button-ghost")
                  .attrs({ type: "button", "aria-label": "Dismiss" })
                  .on("click", ClaimPageMessage.ClickedDismissActionError())
                  .children(Icon(h, "x"))
              )
        )
  )
})

/**
 * Why the claim waits for a person: triage ("classified as an invoice"), or
 * four-eyes ("approved by Hanne, waiting for a manager's second approval").
 */
const waitBanner = ClaimPageDef.fragment((h, claim: ClaimDetail) =>
  claim.summary.state === "waiting_triage"
    ? h.div
        .class("banner", "banner-info")
        .attr("data-testid", "triage")
        .children(
          Icon(h, "info"),
          h.div(
            h.strong(
              claim.classification === null
                ? "Probably not a claim."
                : `Classified as ${documentTypeLabels[claim.classification.documentType].toLowerCase()} (${Math.round(claim.classification.confidence * 100)}%): probably not a claim.`
            ),
            h.div
              .class("sub")
              .children(
                claim.classification?.reason,
                " Close it as not a claim, or process it as a claim: extraction, rules and the decision follow."
              )
          )
        )
    : claim.summary.state === "waiting_second_approval"
      ? h.div
          .class("banner", "banner-info")
          .attr("data-testid", "four-eyes")
          .children(
            Icon(h, "shield"),
            h.div(
              h.strong(`Approved by ${displayName(claim.firstApprovalBy)}, waiting for a manager's second approval.`),
              h.div
                .class("sub")
                .children(
                  `Four-eyes: above ${euros(defaultPolicy.fourEyesAboveAmount)} a second approval by a different user with the manager role closes the claim.`
                )
            )
          )
      : claim.summary.state === "waiting_review" && claim.decision?.requiresSecondApproval === true
        ? h.div
            .class("banner", "banner-quiet")
            .children(
              Icon(h, "shield"),
              h.span("Four-eyes applies: after the first approval a manager must approve as well.")
            )
        : null
)

// ---------------------------------------------------------------------------

const decideError = (error: { readonly _tag: string; readonly message?: string }) =>
  error._tag === "ActionNotAllowed" && error.message !== undefined
    ? error.message
    : error._tag === "ClaimNotFound"
      ? "This claim no longer exists."
      : "The request didn't reach the server. Try again."

/**
 * What a decision did, from the request and the returned claim. The server
 * answers with the claim `finalising` for every action; the workflow then
 * continues (extraction after triage, the second-approval or info wait), or
 * closes it.
 */
const decidedText = (claim: ClaimDetail, actor: UserId, action: ReviewAction, secondApproval: boolean): string => {
  const who = displayName(actor)
  if (action === "not_a_claim") return `Closed as not a claim by ${who}.`
  if (action === "process_as_claim") return `Processed as a claim by ${who}: extraction, rules and the decision follow.`
  if (action === "request_info") return `Information requested from the claimant by ${who}.`
  if (action === "approve" && !secondApproval && claim.decision?.requiresSecondApproval === true)
    return `Approved by ${who}. Waiting for a manager's second approval.`
  const done = claim.summary.state === "closed"
  return action === "approve"
    ? `Claim approved by ${who}.${done ? "" : " Finalising: CRM case and email to the claimant."}`
    : `Claim rejected by ${who}.${done ? "" : " Finalising: email to the claimant."}`
}

/** `secondApproval`: the claim was waiting for the second approval when the user decided. */
const runDecide = (id: ClaimId, actor: UserId, action: ReviewAction, reason: string | null, secondApproval: boolean) =>
  DecideClaim.make({ params: { id }, payload: { actor, action, reason } }).pipe(
    Command.match({
      onSuccess: (claim) =>
        ClaimPageMessage.SucceededDecide({ text: decidedText(claim, actor, action, secondApproval) }),
      onFailure: (error) => ClaimPageMessage.FailedDecide({ user: actor, text: decideError(error) })
    })
  )

const inSecondApproval = (claim: AsyncResult.AsyncResult<ClaimDetail, unknown>) =>
  Option.exists(AsyncResult.value(claim), (c) => c.summary.state === "waiting_second_approval")

export const ClaimPageNoDeps = ClaimPageDef.make({
  init: () => ({
    now: 0,
    hovered: null,
    focused: null,
    scrollSeq: 0,
    revealSeq: 0,
    zoom: 1,
    page: 1,
    dialog: null,
    reason: "",
    notice: null,
    actionError: null,
    editing: null,
    returnFocus: null,
    fieldError: null
  }),
  update: {
    Ticked: ($, { now }) => $.evolve({ now }),
    HoveredField: ($, { path }) => $.evolve({ hovered: path }),
    ClickedField: ($, { path }) => {
      const claim = $.queries.claim
      const extraction = AsyncResult.isSuccess(claim) ? claim.value.extraction : null
      const source = evidenceOf(extraction, path)?.source ?? null
      const box = source?.box ?? null
      return $.evolve({
        focused: path,
        scrollSeq: (n) => n + 1,
        page: (p) => source?.page ?? p,
        zoom: (z) => zoomFor(z, box)
      })
    },
    ClickedBox: ($, { path }) => $.evolve({ focused: path, revealSeq: (n) => n + 1 }),
    ClickedZoom: ($, { zoom }) => $.evolve({ zoom: clampZoom(zoom) }),
    ClickedPage: ($, { page }) => $.evolve({ page, focused: null }),
    // Reject and request info ask for a reason first; the others decide at once.
    ClickedAction: ($, { action }) =>
      action === "reject" || action === "request_info"
        ? $.evolve({ dialog: action, reason: "", notice: null, actionError: null })
        : $.evolve({ notice: null, actionError: null }).run(
            runDecide($.props.id, $.reads.preferences.user, action, null, inSecondApproval($.queries.claim))
          ),
    UpdatedReason: ($, { reason }) => $.evolve({ reason }),
    SubmittedReasonForm: ($) =>
      $.model.dialog === null || $.model.reason.trim() === ""
        ? $.model
        : $.evolve({ dialog: null }).run(
            runDecide(
              $.props.id,
              $.reads.preferences.user,
              $.model.dialog,
              $.model.reason.trim(),
              inSecondApproval($.queries.claim)
            )
          ),
    CancelledDialog: ($) => $.evolve({ dialog: null }),
    // The action buttons go away with the decision: focus moves to the notice
    // instead of dropping to the page.
    SucceededDecide: ($, { text }) =>
      $.evolve({ notice: { tone: "ok", text }, actionError: null }).run(
        HtmlCommand.Focus.make({ ref: NoticeBox }).pipe(Command.asNoop)
      ),
    FailedDecide: ($, { user, text }) => $.evolve({ actionError: { user, text } }),
    ClickedEditField: ($, { path, draft }) =>
      $.evolve({ editing: { path, draft }, fieldError: null, notice: null }).run(
        ...(path === "submitterLanguage"
          ? [HtmlCommand.Focus.make({ ref: EditSelect }).pipe(Command.asNoop)]
          : [
              HtmlCommand.Focus.make({ ref: EditInput }).pipe(Command.asNoop),
              HtmlCommand.Select.make({ ref: EditInput, options: { start: 0, end: draft.length } }).pipe(Command.asNoop)
            ])
      ),
    UpdatedDraft: ($, { draft }) => $.evolve({ editing: (e) => (e === null ? e : { ...e, draft }) }),
    SubmittedFieldForm: ($) => {
      const editing = $.model.editing
      if (editing === null) return $.model
      const { path, draft } = editing
      return $.evolve({ fieldError: null }).run(
        CorrectField.make({
          params: { id: $.props.id },
          payload: { actor: $.reads.preferences.user, path, value: draftValue(path, draft) }
        }).pipe(
          Command.match({
            onSuccess: () => ClaimPageMessage.SucceededCorrect({ path }),
            onFailure: (error) => ClaimPageMessage.FailedCorrect({ path, text: decideError(error) })
          })
        )
      )
    },
    // Focus goes back to the field's edit button, so keyboard users keep their place.
    CancelledEdit: ($) =>
      $.evolve({ editing: null, fieldError: null, returnFocus: $.model.editing?.path ?? null }).run(
        HtmlCommand.Focus.make({ ref: EditButton }).pipe(Command.asNoop)
      ),
    SucceededCorrect: ($, { path }) =>
      $.evolve({
        editing: (e) => (e?.path === path ? null : e),
        fieldError: null,
        focused: path,
        returnFocus: path,
        notice: { tone: "ok", text: `${fieldLabel(path)} corrected. Rules and decision re-evaluated.` }
      }).run(HtmlCommand.Focus.make({ ref: EditButton }).pipe(Command.asNoop)),
    FailedCorrect: ($, { path, text }) => $.evolve({ fieldError: { path, text } }),
    ClickedRevalidate: ($) =>
      $.evolve({ notice: null }).run(
        RevalidateClaim.make({ params: { id: $.props.id }, payload: { actor: $.reads.preferences.user } }).pipe(
          Command.match({
            onSuccess: (claim) =>
              ClaimPageMessage.SucceededRevalidate({
                text: `Validation re-run: ${claim.rules.filter((r) => r.status === "pass").length} of ${claim.rules.length} rules pass, decision ${claim.decision === null ? "none" : decisionLabels[claim.decision.outcome].toLowerCase()}.`
              }),
            onFailure: (error) => ClaimPageMessage.FailedRevalidate({ text: decideError(error) })
          })
        )
      ),
    SucceededRevalidate: ($, { text }) => $.evolve({ notice: { tone: "ok", text } }),
    FailedRevalidate: ($, { text }) => $.evolve({ notice: { tone: "bad", text } }),
    ClickedDismissNotice: ($) => $.evolve({ notice: null }),
    ClickedDismissActionError: ($) => $.evolve({ actionError: null })
  },
  subscriptions: () => [clockSubscription((now) => ClaimPageMessage.Ticked({ now }))],
  head: ({ props, queries }) => [
    Head.title(
      Option.match(AsyncResult.value(queries.claim), {
        onNone: () => `Claim ${props.id}`,
        onSome: (claim) => claim.summary.submitterName ?? claim.summary.fileName
      })
    )
  ],
  view: (h, model) => {
    // A failed re-fetch keeps the last claim on screen, with a banner.
    const { result, stale } = withPrevious(h.queries.claim)
    const notice = (tone: "ok" | "bad") =>
      model.notice?.tone === tone &&
      h.div
        .ref(NoticeBox)
        .class("notice", `notice-${tone}`)
        .attrs({ tabindex: "-1", "data-testid": "notice" })
        .children(
          Icon(h, tone === "ok" ? "check" : "alert"),
          h.span(model.notice.text),
          h.button
            .class("icon-button", "icon-button-ghost")
            .attrs({ type: "button", "aria-label": "Dismiss" })
            .on("click", ClaimPageMessage.ClickedDismissNotice())
            .children(Icon(h, "x"))
        )
    return AsyncResult.match(result, {
      onInitial: () => h.section.class("page").children(h.div.class("card", "empty").children("Loading claim…")),
      onFailure: (failure) =>
        h.section.class("page").children(
          h.div
            .class("card", "empty", "error")
            .attr("role", "alert")
            .children(
              Option.exists(AsyncResult.error(failure), (e) => e._tag === "ClaimNotFound")
                ? "This claim doesn't exist."
                : "The claim couldn't be loaded.",
              " ",
              h.a.attr("href", AppRoute.Claims.href()).children("Back to all claims")
            )
        ),
      onSuccess: ({ value: claim }) =>
        h.section.class("page", "claim-page").children(
          stale && ConnectionLost(h),
          header(h, claim, model),
          waitBanner(h, claim),
          // Live regions that stay in the page, so a notice put into them is announced.
          h.div.class("live-region").attr("role", "status").children(notice("ok")),
          h.div.class("live-region").attr("role", "alert").children(notice("bad")),
          h.div.class("claim-grid").children(
            pageViewer(h, claim, model),
            h.div
              .class("claim-side")
              .onMount(RevealField({ path: model.focused, seq: model.revealSeq }))
              .children(
                claim.extraction === null
                  ? h.section
                      .class("card", "empty")
                      .children(
                        isProcessing(claim.summary.state)
                          ? [
                              h.span.class("spinner"),
                              "Reading the document… fields appear here when extraction finishes."
                            ]
                          : claim.summary.state === "waiting_triage"
                            ? "No fields yet: they are extracted if the document is processed as a claim."
                            : claim.classification !== null && !isClaimDocument(claim.classification.documentType)
                              ? `Not a claim: classified as ${documentTypeLabels[claim.classification.documentType].toLowerCase()} (${claim.classification.reason}).`
                              : "Nothing was extracted from this document."
                      )
                  : fieldsPanel(h, claim, claim.extraction, model),
                claim.rules.length > 0 && rulesPanel(h, claim),
                decisionPanel(h, claim),
                Timeline(h, claim, model.now)
              )
          ),
          reasonDialog(h, model)
        )
    })
  }
})

export const ClaimPage = ClaimPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetClaim.layer, ListClaims.layer, DecideClaim.layer, CorrectField.layer, RevalidateClaim.layer).pipe(
      Layer.provide(ClaimsClient.layer)
    )
  )
)
