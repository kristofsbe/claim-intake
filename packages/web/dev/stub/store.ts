/**
 * The stub's in-memory claims and what changes them: uploads that walk through
 * the workflow states over a few seconds, review decisions with four-eyes,
 * field corrections and re-validation (with the real domain rules when the
 * reference data is there).
 */
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  ActionNotAllowed,
  type AiCallInfo,
  type ClaimDetail,
  ClaimDetail as ClaimDetailSchema,
  ClaimNotFound,
  type ClaimState,
  type Decision,
  type DocumentType,
  type Extraction,
  type FieldEvidence,
  fieldLabel,
  fieldPaths,
  getFieldValue,
  InvalidUpload,
  isClaimDocument,
  type OtherClaim,
  type ReviewAction,
  type RuleResult,
  type RuleStatus,
  roleOf,
  ruleIds,
  setFieldValue,
  type TimelineEvent,
  type UserId,
  type WarrantyClaim
} from "@claim-intake/domain"
import { Effect, Schema } from "effect"
import { claimFixtures } from "../fixtures/claims.ts"
import { type KnownDocument, matchDocument, type Page, preparePages, sha256 } from "./documents.ts"
import { decideFor, evaluate } from "./reference.ts"

/** Multiplies every simulated delay; `STUB_SPEED=0.25` runs the pipeline four times faster. */
const speed = Number(process.env.STUB_SPEED ?? 1)
const langfuseHost = process.env.LANGFUSE_HOST ?? "http://localhost:3201"
const fixturePages = join(import.meta.dirname, "..", "fixtures", "pages")

interface Meta {
  /** The date the rules treat as "received" (truth documents carry their own). */
  readonly receivedDate: string
  readonly documentConfidence: number
}

const store = new Map<string, ClaimDetail>()
const meta = new Map<string, Meta>()
const pages = new Map<string, ReadonlyArray<Page>>()
/** Bumped on reset, so timers of an earlier generation do nothing. */
let generation = 0
/** Upload ids keep counting across resets, so page images rendered for an earlier claim are never reused. */
let nextNumber = 414
let nextEventId = 10_000

export const reset = () => {
  generation++
  store.clear()
  meta.clear()
  pages.clear()
  for (const f of claimFixtures) {
    const claim = Schema.decodeUnknownSync(ClaimDetailSchema)(f)
    store.set(claim.summary.id, claim)
    meta.set(claim.summary.id, {
      receivedDate: new Date().toISOString().slice(0, 10),
      documentConfidence: claim.classification?.confidence ?? 0.98
    })
  }
}
reset()

export const size = () => store.size

export const list = (state: ClaimState | undefined) =>
  Array.from(store.values())
    .map((c) => c.summary)
    .filter((s) => state === undefined || s.state === state)
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))

export const find = (id: string) =>
  Effect.suspend(() => {
    const claim = store.get(id)
    return claim === undefined ? Effect.fail(new ClaimNotFound({ id })) : Effect.succeed(claim)
  })

const save = (claim: ClaimDetail) => {
  store.set(claim.summary.id, claim)
  return claim
}

/** The page image to serve: an uploaded or rendered page, else a fixture PNG. */
export const pageImage = async (id: string, page: number) => {
  const p = pages.get(id)?.[page - 1]
  if (p !== undefined) return { bytes: await readFile(p.file), contentType: p.contentType }
  const bytes = await readFile(join(fixturePages, `${id}-${page}.png`)).catch(() => null)
  return bytes === null ? null : { bytes, contentType: "image/png" }
}

// ---------------------------------------------------------------------------
// Helpers

const nowIso = () => new Date().toISOString()
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()
const names: Record<UserId, string> = { hanne: "Hanne", mathieu: "Mathieu", sofie: "Sofie", system: "System" }

const event = (
  kind: TimelineEvent["kind"],
  title: string,
  detail = "",
  actor: UserId | null = "system",
  ai: AiCallInfo | null = null
): TimelineEvent => ({ id: nextEventId++, at: nowIso(), kind, title, detail, actor, ai })

const append = (claim: ClaimDetail, ...events: ReadonlyArray<TimelineEvent>): ClaimDetail => ({
  ...claim,
  timeline: [...claim.timeline, ...events],
  totalCostUsd: [...claim.timeline, ...events].reduce((sum, e) => sum + (e.ai?.costUsd ?? 0), 0)
})

const withState = (claim: ClaimDetail, state: ClaimState): ClaimDetail => ({
  ...claim,
  summary: { ...claim.summary, state }
})

/** Copies the extracted values and the decision into the summary. */
const syncSummary = (claim: ClaimDetail): ClaimDetail => {
  const v = claim.extraction?.values
  return {
    ...claim,
    summary: {
      ...claim.summary,
      submitterName: v?.submitterName ?? null,
      brand: v?.brand ?? null,
      model: v?.model ?? null,
      totalAmount: v?.totalAmount ?? null,
      decision: claim.decision?.outcome ?? null
    }
  }
}

const waiting = (state: ClaimState) =>
  state === "waiting_review" || state === "waiting_second_approval" || state === "waiting_info"

/** As the server: no corrections or re-validation in the second approval (both approvers see the same data). */
const editable = (state: ClaimState) => state === "waiting_review" || state === "waiting_info"

/** Deterministic pseudo-random in [0, 1). */
const noise = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return ((h >>> 0) % 10_000) / 10_000
}

const aiCall = (model: string, promptVersion: string, input: number, output: number, latencyMs: number): AiCallInfo => {
  const [inPrice, outPrice] = model.includes("haiku") ? [1, 5] : [3, 15]
  return {
    model,
    promptVersion,
    inputTokens: input,
    outputTokens: output,
    costUsd: Math.round(((input * inPrice + output * outPrice) / 1_000_000) * 10_000) / 10_000,
    latencyMs,
    mode: "replay"
  }
}

const otherClaimsThan = (id: string): ReadonlyArray<OtherClaim> =>
  Array.from(store.values()).flatMap((c) => {
    const v = c.extraction?.values
    return c.summary.id !== id &&
      c.summary.finalOutcome !== "not_a_claim" &&
      v?.serialNumber != null &&
      v.failureDate !== null
      ? [{ id: c.summary.id, serial: v.serialNumber, failureDate: v.failureDate }]
      : []
  })

const ruleMessages: Record<RuleStatus, string> = {
  pass: "Passed.",
  fail: "Failed.",
  unknown: "Could not be checked."
}

/** Rules for a claim: the domain rules when available, else `fallback`. */
const rulesFor = (id: string, values: WarrantyClaim, fallback: ReadonlyArray<RuleResult>) =>
  evaluate(values, meta.get(id)?.receivedDate ?? nowIso().slice(0, 10), otherClaimsThan(id)) ?? fallback

/** Re-runs the rules and the decision after a change to the values. */
const revalidated = (claim: ClaimDetail): ClaimDetail => {
  if (claim.extraction === null) return claim
  const rules = rulesFor(claim.summary.id, claim.extraction.values, claim.rules)
  const decision: Decision = decideFor(claim.extraction, rules, meta.get(claim.summary.id)?.documentConfidence ?? 0.98)
  return syncSummary({ ...claim, rules, decision })
}

const ruleSummary = (rules: ReadonlyArray<RuleResult>) => {
  const count = (s: RuleStatus) => rules.filter((r) => r.status === s).length
  return [
    `${count("pass")} pass`,
    count("fail") > 0 && `${count("fail")} fail`,
    count("unknown") > 0 && `${count("unknown")} unknown`
  ]
    .filter(Boolean)
    .join(", ")
}

const decisionTitle = (d: Decision) =>
  d.outcome === "auto_approve"
    ? "Auto-approved"
    : d.outcome === "suggest_reject"
      ? "Suggested reject"
      : "Sent to review"

// ---------------------------------------------------------------------------
// Upload and the simulated pipeline

const allowedTypes: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png"
}

export interface Upload {
  readonly fileName: string
  readonly contentType: string
  readonly bytes: Uint8Array
  /** Demo plays re-ingest the same files on purpose: skip the duplicate check. */
  readonly demo?: boolean
}

export const ingest = (upload: Upload): { readonly id: string; readonly duplicate: boolean } | InvalidUpload => {
  const ext = upload.fileName.split(".").pop()?.toLowerCase() ?? ""
  const mediaType = Object.values(allowedTypes).includes(upload.contentType) ? upload.contentType : allowedTypes[ext]
  if (mediaType === undefined) return new InvalidUpload({ message: "Only PDF, JPG and PNG files are accepted." })
  if (upload.bytes.byteLength === 0) return new InvalidUpload({ message: "The file is empty." })
  if (upload.bytes.byteLength > 10 * 1024 * 1024)
    return new InvalidUpload({ message: "The file is larger than 10 MB." })

  const hash = sha256(upload.bytes)
  if (upload.demo !== true) {
    const existing = Array.from(store.values()).find((c) => c.sha256 === hash)
    if (existing !== undefined) return { id: existing.summary.id, duplicate: true }
  }

  const id = `clm-26-${String(nextNumber++).padStart(4, "0")}`
  const known = matchDocument(upload.fileName, hash)
  const receivedDate = known?.truth.receivedDate ?? nowIso().slice(0, 10)
  const documentConfidence = known === undefined ? 0.71 : known.truth.degradation !== null ? 0.93 : 0.98
  meta.set(id, { receivedDate, documentConfidence })

  save({
    summary: {
      id: id as ClaimDetail["summary"]["id"],
      receivedAt: nowIso(),
      fileName: upload.fileName,
      submitterName: null,
      brand: null,
      model: null,
      totalAmount: null,
      decision: null,
      state: "received",
      flags: { reminded: false, escalated: false, stale: false },
      waitingSince: null,
      nextDeadline: null,
      nextDeadlineKind: null,
      assignee: null,
      finalOutcome: null
    },
    mediaType,
    sha256: upload.demo === true ? sha256(new TextEncoder().encode(`${hash}${id}`)) : hash,
    pages: [],
    classification: null,
    extraction: null,
    rules: [],
    decision: null,
    firstApprovalBy: null,
    closeReason: null,
    crmCaseId: null,
    corrections: [],
    timeline: [
      event(
        "received",
        "Document received",
        `${upload.demo === true ? "Demo play" : "Uploaded via the intake page"} · ${(upload.bytes.byteLength / 1024).toFixed(0)} KB`
      )
    ],
    traceUrl: `${langfuseHost}/project/claim-intake/traces/${hash.slice(0, 32)}`,
    totalCostUsd: 0
  })

  const prepared = preparePages(id, upload.bytes, mediaType)
  if (known === undefined && /^corrupt/i.test(upload.fileName)) simulateFailure(id, prepared)
  else simulate(id, known, prepared)
  return { id, duplicate: false }
}

/** Runs `f` on the claim after `seconds` (scaled by STUB_SPEED), unless the store was reset meanwhile. */
const later = (id: string) => {
  const gen = generation
  return (seconds: number, f: (claim: ClaimDetail) => ClaimDetail | Promise<ClaimDetail>) =>
    setTimeout(
      async () => {
        const claim = store.get(id)
        if (gen !== generation || claim === undefined) return
        save(await f(claim))
      },
      seconds * 1000 * speed
    )
}

/** Uploads named `corrupt*`: classified as a claim form, then extraction fails ("Failed at extract"). */
const simulateFailure = (id: string, prepared: Promise<ReadonlyArray<Page>>) => {
  const at = later(id)
  at(0.5, (c) => withState(c, "preparing"))
  at(1.3, async (c) => {
    const ps = await prepared
    pages.set(id, ps)
    return withState(
      append(
        { ...c, pages: ps.map((p, i) => ({ page: i + 1, width: p.width, height: p.height })) },
        event("step", "Pages prepared", `${ps.length} page${ps.length === 1 ? "" : "s"} · 110 dpi`)
      ),
      "classifying"
    )
  })
  at(2.2, (c) =>
    withState(
      append(
        {
          ...c,
          classification: { documentType: "claim_form", confidence: 0.81, reason: "Looks like a claim form" }
        },
        event(
          "ai_call",
          "Classified as claim form",
          "confidence 0.81",
          "system",
          aiCall("claude-haiku-5-5", "classify-v2", 2210, 96, 1480)
        )
      ),
      "extracting"
    )
  )
  at(3, (c) =>
    append(
      withState(c, "failed"),
      event("error", "Failed at extract", "The model's answer didn't match the extraction schema after 2 attempts")
    )
  )
}

const simulate = (id: string, known: KnownDocument | undefined, prepared: Promise<ReadonlyArray<Page>>) => {
  const at = later(id)

  const truth = known?.truth
  const documentType: DocumentType = truth?.documentType ?? "other"
  const isClaim = isClaimDocument(documentType) && truth?.values != null

  at(0.5, (c) => withState(c, "preparing"))
  at(1.3, async (c) => {
    const ps = await prepared
    pages.set(id, ps)
    return withState(
      append(
        { ...c, pages: ps.map((p, i) => ({ page: i + 1, width: p.width, height: p.height })) },
        event("step", "Pages prepared", `${ps.length} page${ps.length === 1 ? "" : "s"} · 110 dpi`)
      ),
      "classifying"
    )
  })
  at(2.4, (c) => {
    const confidence = meta.get(id)?.documentConfidence ?? 0.9
    const label = documentType.replaceAll("_", " ")
    const reason =
      truth === undefined
        ? "No claim form, letter or invoice layout recognised"
        : isClaim
          ? truth.layout === "letter"
            ? "Free-form letter describing a defect and asking for warranty"
            : "Warranty claim form with appliance and parts sections"
          : `Looks like ${label === "other" ? "an unrelated letter" : `an ${label}`}`
    return withState(
      append(
        { ...c, classification: { documentType, confidence, reason } },
        event(
          "ai_call",
          `Classified as ${label}`,
          `confidence ${confidence.toFixed(2)}`,
          "system",
          aiCall("claude-haiku-5-5", "classify-v2", 2210 + Math.round(noise(id) * 300), 96, 1480)
        )
      ),
      isClaim ? "extracting" : "finalising"
    )
  })

  if (!isClaim || truth?.values == null) {
    at(3.2, (c) =>
      append(
        {
          ...c,
          summary: { ...c.summary, state: "closed", finalOutcome: "not_a_claim" },
          closeReason: `Classified as ${documentType.replaceAll("_", " ")}, not a warranty claim`
        },
        event("email", "Reply sent to sender", "Explains how to submit a warranty claim"),
        event("closed", "Closed as not a claim")
      )
    )
    return
  }

  const values = truth.values
  at(4.2, (c) => {
    const extraction = extractionFrom(id, truth, values)
    const boxed = Object.values(extraction.evidence).filter((e) => e.source !== null).length
    const total = Object.keys(extraction.evidence).length
    return withState(
      syncSummary(
        append(
          { ...c, extraction },
          event(
            "ai_call",
            "Fields extracted",
            `strategy A · ${total} values`,
            "system",
            aiCall("claude-sonnet-5-5", "extract-v3", 4700 + Math.round(noise(`${id}x`) * 900), 940, 5860)
          ),
          event("step", "Sources located", `${boxed} of ${total} values found on the page`)
        )
      ),
      "validating"
    )
  })
  at(5.2, (c) => {
    const expected = truth.expectedRules
    const fallback: ReadonlyArray<RuleResult> = ruleIds.map((rule) => ({
      rule,
      status: expected?.[rule] ?? "unknown",
      message: ruleMessages[expected?.[rule] ?? "unknown"],
      fields: []
    }))
    const next = revalidated({ ...c, rules: rulesFor(id, values, fallback) })
    const decision = next.decision!
    const decided = append(
      next,
      event("rules", "Rules evaluated", ruleSummary(next.rules)),
      event("decision", decisionTitle(decision), decision.reasons.map((r) => r.code).join(", "))
    )
    if (decision.outcome === "auto_approve") return withState(decided, "finalising")
    return append(
      {
        ...decided,
        summary: {
          ...decided.summary,
          state: "waiting_review",
          waitingSince: nowIso(),
          nextDeadline: inHours(2),
          nextDeadlineKind: "reminder",
          assignee: "hanne"
        }
      },
      event("wait_started", "Waiting for a handler", "Assigned to Hanne · reminder after 2 hours")
    )
  })
  at(6.1, (c) => {
    if (c.summary.state !== "finalising") return c
    const crm = `CRM-${105_000 + Math.floor(noise(id) * 900)}`
    return append(
      {
        ...c,
        summary: { ...c.summary, state: "closed", finalOutcome: "approved" },
        crmCaseId: crm,
        closeReason: "Auto-approved: all rules pass and the amount is within the limit"
      },
      event("crm_case", "CRM case created", crm),
      event("email", "Confirmation sent to claimant", `Language: ${(values.submitterLanguage ?? "nl").toUpperCase()}`),
      event("closed", "Closed as approved")
    )
  })
}

const extractionFrom = (id: string, truth: KnownDocument["truth"], values: WarrantyClaim): Extraction => {
  const base = truth.handwritten ? 0.87 : truth.degradation !== null ? 0.9 : 0.95
  const evidence: Record<string, FieldEvidence> = {}
  for (const path of fieldPaths(values)) {
    if (getFieldValue(values, path) === null) continue
    const box = truth.boxes[path]
    const confidence = Math.min(0.995, base + (noise(`${id}${path}`) - 0.3) * 0.08)
    evidence[path] =
      box === undefined
        ? { confidence: Math.min(confidence, 0.82), source: null }
        : {
            confidence: Math.round(confidence * 100) / 100,
            source: {
              page: box.page,
              box: box.box,
              ocrConfidence: Math.round(Math.min(0.99, confidence + 0.02) * 100) / 100,
              matchScore: box.approximate ? 0.84 : 0.97
            }
          }
  }
  return { strategy: "A", values, evidence }
}

// ---------------------------------------------------------------------------
// Review decisions

const close = (claim: ClaimDetail, outcome: "approved" | "rejected", reason: string): ClaimDetail =>
  append(
    {
      ...claim,
      summary: {
        ...claim.summary,
        state: "closed",
        finalOutcome: outcome,
        waitingSince: null,
        nextDeadline: null,
        nextDeadlineKind: null,
        assignee: null
      },
      closeReason: reason,
      crmCaseId: outcome === "approved" ? `CRM-${104_900 + Math.floor(noise(claim.summary.id) * 99)}` : claim.crmCaseId
    },
    ...(outcome === "approved" ? [event("crm_case", "CRM case created", "")] : []),
    event("email", "Outcome sent to claimant", ""),
    event("closed", `Closed as ${outcome}`, "")
  )

export const decide = Effect.fn("decide")(function* (
  id: string,
  request: { readonly actor: UserId; readonly action: ReviewAction; readonly reason: string | null }
) {
  const claim = yield* find(id)
  const { action, actor } = request
  const reason = request.reason?.trim() || null
  const state = claim.summary.state
  if (!waiting(state)) {
    return yield* new ActionNotAllowed({
      message: `This claim is ${state.replaceAll("_", " ")}: there is nothing to decide.`
    })
  }
  if (action !== "approve" && reason === null) {
    return yield* new ActionNotAllowed({
      message: action === "reject" ? "A reason is required to reject a claim." : "Say what information you need."
    })
  }
  if (state === "waiting_second_approval") {
    const first = names[claim.firstApprovalBy ?? "system"]
    if (claim.firstApprovalBy === actor) {
      return yield* new ActionNotAllowed({
        message: `Four-eyes: you gave the first approval. The second approval must come from a different user with the manager role.`
      })
    }
    if (roleOf(actor) !== "manager") {
      return yield* new ActionNotAllowed({
        message: `Four-eyes: approved by ${first}, waiting for a manager's second approval. ${names[actor]} is not a manager.`
      })
    }
  }
  const who = names[actor]
  if (action === "approve") {
    if (state !== "waiting_second_approval" && claim.decision?.requiresSecondApproval === true) {
      return finalise(claim, event("human_action", `Approved by ${who}`, "First approval (four-eyes)", actor), (c) =>
        append(
          {
            ...c,
            firstApprovalBy: actor,
            summary: {
              ...c.summary,
              state: "waiting_second_approval",
              waitingSince: nowIso(),
              assignee: "mathieu",
              nextDeadline: inHours(2),
              nextDeadlineKind: "reminder",
              flags: { reminded: false, escalated: false, stale: false }
            }
          },
          event("wait_started", "Waiting for second approval", "Assigned to Mathieu (manager)")
        )
      )
    }
    const detail = claim.firstApprovalBy !== null ? "Second approval" : (reason ?? "Approved after review")
    return finalise(claim, event("human_action", `Approved by ${who}`, detail, actor), (c) =>
      close(c, "approved", reason ?? "Approved after review")
    )
  }
  if (action === "reject") {
    return finalise(claim, event("human_action", `Rejected by ${who}`, reason ?? "", actor), (c) =>
      close(c, "rejected", reason ?? "")
    )
  }
  return finalise(claim, event("human_action", `Info requested by ${who}`, reason ?? "", actor), (c) =>
    append(
      {
        ...c,
        summary: {
          ...c.summary,
          state: "waiting_info",
          waitingSince: nowIso(),
          nextDeadline: inHours(24),
          nextDeadlineKind: "reminder",
          flags: { reminded: false, escalated: false, stale: false }
        }
      },
      event("email", "Info request sent to claimant", ""),
      event("wait_started", "Waiting for the claimant", "Reminder after 24 hours")
    )
  )
})

/**
 * As the server: a decision answers with the claim `finalising` (the pending
 * wait cleared); the workflow then opens the next wait or closes the claim, a
 * moment later (`then`).
 */
const finalise = (claim: ClaimDetail, decided: TimelineEvent, then: (claim: ClaimDetail) => ClaimDetail) => {
  later(claim.summary.id)(1.5, (c) => (c.summary.state === "finalising" ? then(c) : c))
  return save(
    append(
      {
        ...claim,
        summary: {
          ...claim.summary,
          state: "finalising",
          waitingSince: null,
          nextDeadline: null,
          nextDeadlineKind: null
        }
      },
      decided
    )
  )
}

// ---------------------------------------------------------------------------
// Corrections and re-validation

const knownPath = (values: WarrantyClaim, path: string) => (fieldPaths(values) as ReadonlyArray<string>).includes(path)

export const correct = Effect.fn("correct")(function* (
  id: string,
  payload: { readonly actor: UserId; readonly path: string; readonly value: string | number | null }
) {
  const claim = yield* find(id)
  if (!editable(claim.summary.state)) {
    return yield* new ActionNotAllowed({
      message:
        claim.summary.state === "waiting_second_approval"
          ? "Fields can't change during the second approval: both approvers must see the same data."
          : "Fields can only be corrected while the claim waits for review or information."
    })
  }
  if (claim.extraction === null) return yield* new ActionNotAllowed({ message: "Nothing has been extracted yet." })
  if (!knownPath(claim.extraction.values, payload.path)) {
    return yield* new ActionNotAllowed({ message: `Unknown field ${payload.path}.` })
  }
  const before = getFieldValue(claim.extraction.values, payload.path)
  const values = setFieldValue(claim.extraction.values, payload.path, payload.value)
  const after = getFieldValue(values, payload.path)
  const previous = claim.extraction.evidence[payload.path]
  // The real server re-locates the value on the page; the stub keeps the box.
  const evidence: Record<string, FieldEvidence> = { ...claim.extraction.evidence }
  if (after === null) delete evidence[payload.path]
  else evidence[payload.path] = { confidence: 1, source: previous?.source ?? null }
  const corrected = revalidated({
    ...claim,
    extraction: { ...claim.extraction, values, evidence },
    corrections: [...claim.corrections, { at: nowIso(), actor: payload.actor, path: payload.path, before, after }]
  })
  return save(
    append(
      corrected,
      event(
        "correction",
        `${fieldLabel(payload.path)} corrected`,
        `${before ?? "empty"} → ${after ?? "empty"}`,
        payload.actor
      ),
      event("rules", "Rules re-evaluated", ruleSummary(corrected.rules))
    )
  )
})

export const revalidate = Effect.fn("revalidate")(function* (id: string) {
  const claim = yield* find(id)
  if (!editable(claim.summary.state)) {
    return yield* new ActionNotAllowed({
      message: "Only a claim waiting for review or information can be re-validated."
    })
  }
  if (claim.extraction === null) return yield* new ActionNotAllowed({ message: "Nothing has been extracted yet." })
  const next = revalidated(claim)
  return save(append(next, event("rules", "Rules re-evaluated", ruleSummary(next.rules))))
})

// ---------------------------------------------------------------------------
// Play demo

/** Feeds the demo documents in one by one; a reset cancels the ones not yet in. */
export const playDemo = (documents: ReadonlyArray<KnownDocument>) => {
  const gen = generation
  documents.forEach((doc, i) => {
    setTimeout(
      async () => {
        if (gen !== generation) return
        const bytes = new Uint8Array(await readFile(doc.path))
        if (gen !== generation) return
        ingest({ fileName: doc.truth.file, contentType: doc.truth.mediaType, bytes, demo: true })
      },
      i * 1500 * speed
    )
  })
  return documents.length
}
