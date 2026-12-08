/**
 * Fixture claims for the stub API, as plain encoded objects. The stub decodes
 * them with the domain `ClaimDetail` Schema at startup, so a fixture that
 * drifts from the contract fails loudly.
 */
import { type FieldEvidence, getFieldValue, type WarrantyClaim } from "@claim-intake/domain"
import { cells, valueBox } from "./layout.ts"

const now = Date.now()
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
const ahead = (minutes: number) => new Date(now + minutes * 60_000).toISOString()

/** How a value is written on the paper form (Belgian dates and amounts). */
export const pageText = (path: string, value: string | number): string => {
  if (typeof value === "number") {
    if (path === "labourHours") return String(value).replace(".", ",")
    return value.toLocaleString("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-")
    return `${d}/${m}/${y}`
  }
  if (path === "submitterLanguage") return value.toUpperCase()
  return value
}

/** Evidence for every non-null value, boxed where the form draws it. */
const evidenceFor = (values: WarrantyClaim, confidence: Record<string, number>): Record<string, FieldEvidence> => {
  const out: Record<string, FieldEvidence> = {}
  for (const cell of cells) {
    const value = getFieldValue(values, cell.path)
    if (value === null) continue
    const c = confidence[cell.path] ?? 0.96
    out[cell.path] = {
      confidence: c,
      source: {
        page: 1,
        box: valueBox(cell, pageText(cell.path, value)),
        ocrConfidence: Math.min(0.99, c + 0.02),
        matchScore: c < 0.8 ? 0.71 : 0.98
      }
    }
  }
  return out
}

const flags = (reminded = false, escalated = false, stale = false) => ({ reminded, escalated, stale })

const aiCall = (latencyMs: number, inputTokens: number, outputTokens: number, costUsd: number) => ({
  model: "claude-sonnet-5-5",
  promptVersion: "extract-v3",
  inputTokens,
  outputTokens,
  costUsd,
  latencyMs,
  mode: "replay"
})

let eventId = 0
const ev = (
  minutesAgo: number,
  kind: string,
  title: string,
  detail = "",
  actor: string | null = "system",
  ai: ReturnType<typeof aiCall> | null = null
) => ({ id: ++eventId, at: ago(minutesAgo), kind, title, detail, actor, ai })

const intakeEvents = (start: number) => [
  ev(start, "received", "Document received", "Uploaded via the intake page"),
  ev(start - 0.2, "step", "Pages prepared", "1 page, 150 dpi"),
  ev(start - 0.4, "ai_call", "Classified as claim form", "confidence 0.98", "system", aiCall(1840, 2310, 120, 0.0083)),
  ev(start - 0.9, "ai_call", "Fields extracted", "strategy A, 24 fields", "system", aiCall(6120, 4890, 980, 0.0294)),
  ev(start - 1, "rules", "Rules evaluated", "R1–R7")
]

const passAll = (overrides: Record<string, { status: string; message: string }> = {}) => {
  const base: Record<string, { status: string; message: string; fields: ReadonlyArray<string> }> = {
    R1: { status: "pass", message: "Serial format and mod-11 check digit are valid.", fields: ["serialNumber"] },
    R2: {
      status: "pass",
      message: "Install date precedes failure date; both in the past.",
      fields: ["installDate", "failureDate"]
    },
    R3: {
      status: "pass",
      message: "Asset is registered at this site address.",
      fields: ["serialNumber", "siteAddress"]
    },
    R4: {
      status: "pass",
      message: "Within the 5-year parts warranty.",
      fields: ["installDate", "failureDate", "brand", "model"]
    },
    R5: {
      status: "pass",
      message: "No earlier claim for this serial and failure date.",
      fields: ["serialNumber", "failureDate"]
    },
    R6: {
      status: "pass",
      message: "Parts are valid for the model; amounts within policy caps.",
      fields: ["parts.0.partNumber", "parts.0.amount", "labourHours", "totalAmount"]
    },
    R7: { status: "pass", message: "Installer VAT number is valid (BE mod-97).", fields: ["installerVat"] }
  }
  return Object.entries(base).map(([rule, r]) => ({ rule, ...r, ...overrides[rule] }))
}

interface Fixture {
  readonly id: string
  readonly fileName: string
  readonly receivedMinutesAgo: number
  readonly state: string
  readonly values: WarrantyClaim | null
  readonly confidence?: Record<string, number>
  readonly rules: ReadonlyArray<unknown>
  readonly decision: unknown
  readonly flags: ReturnType<typeof flags>
  readonly waitingMinutes: number | null
  readonly deadline: { readonly minutes: number; readonly kind: "reminder" | "escalation" | "stale" } | null
  readonly assignee: string | null
  readonly finalOutcome: string | null
  readonly firstApprovalBy?: string
  readonly closeReason?: string
  readonly crmCaseId?: string
  readonly classification?: unknown
  readonly timeline: ReadonlyArray<unknown>
}

const aqua9: WarrantyClaim = {
  submitterName: "Sofie Van den Broeck",
  submitterCompany: null,
  submitterEmail: "sofie.vdbroeck@telenet.example",
  submitterPhone: "+32 478 21 64 09",
  submitterLanguage: "nl",
  siteAddress: "Kerkstraat 41, 9050 Gentbrugge",
  brand: "Noordwind",
  model: "Noordwind Aqua 9",
  serialNumber: "NW-2114-00387-6",
  installDate: "2021-05-17",
  failureDate: "2026-11-28",
  errorCode: "E12",
  faultDescription: "Unit stops with E12 after 10 minutes, outdoor fan keeps running",
  installerName: "Warmtetechniek De Smet BV",
  installerVat: "BE 0645.912.337",
  parts: [
    { partNumber: "NW-P-COMP6", description: "Compressor (6-9 kW, R290)", amount: 1012.5 },
    { partNumber: "NW-P-EEV", description: "Electronic expansion valve", amount: 68 }
  ],
  labourHours: 2.5,
  totalAmount: 1240.5,
  invoiceNumber: "WTDS-2026-1187"
}

const combi28: WarrantyClaim = {
  submitterName: "Julien Lambert",
  submitterCompany: "Chauffage Lambert SRL",
  submitterEmail: "julien@chauffage-lambert.example",
  submitterPhone: "+32 81 22 47 90",
  submitterLanguage: "fr",
  siteAddress: "Rue des Tilleuls 8, 5000 Namur",
  brand: "Ardenne Thermique",
  model: "Ardenne Thermique Combi 28",
  serialNumber: "AT-LG-19004211-X",
  installDate: "2020-02-03",
  failureDate: "2026-11-30",
  errorCode: "F28",
  faultDescription: "Ignition failure, no flame detected after three attempts",
  installerName: "Chauffage Lambert SRL",
  installerVat: "BE 0811.274.553",
  parts: [
    { partNumber: "AT-P-HEX28", description: "Primary heat exchanger", amount: 1420 },
    { partNumber: "AT-P-IGN", description: "Ignition electrode kit", amount: 85 }
  ],
  labourHours: 4,
  totalAmount: 1890,
  invoiceNumber: "CL-26-0412"
}

const d450: WarrantyClaim = {
  submitterName: "Pieter Claes",
  submitterCompany: "Claes Ventilatie",
  submitterEmail: "pieter@claesventilatie.example",
  submitterPhone: "+32 3 455 12 98",
  submitterLanguage: "nl",
  siteAddress: "Molenlei 112, 2640 Mortsel",
  brand: "Polderlucht",
  model: "Polderlucht D450",
  serialNumber: "PL-2018-002291-7",
  installDate: "2018-09-12",
  failureDate: "2026-11-20",
  errorCode: "P4",
  faultDescription: "Supply fan fault, unit in safe mode",
  installerName: "Claes Ventilatie",
  installerVat: "BE 0732.118.904",
  parts: [
    { partNumber: "PL-P-FAN450", description: "Supply fan assembly", amount: 389 },
    { partNumber: null, description: null, amount: null }
  ],
  labourHours: 1.5,
  totalAmount: 476,
  invoiceNumber: "CV-2026-311"
}

const aqua6: WarrantyClaim = {
  ...aqua9,
  submitterName: "Marc Peeters",
  submitterEmail: "marc.peeters@proximus.example",
  submitterPhone: "+32 495 70 11 32",
  siteAddress: "Diestsesteenweg 220, 3010 Kessel-Lo",
  model: "Noordwind Aqua 6",
  serialNumber: "NW-2203-01422-8",
  installDate: "2022-01-21",
  failureDate: "2026-11-02",
  errorCode: "E33",
  faultDescription: "Outdoor temperature sensor reads -40, heating stuck on max",
  installerName: "Installatiebedrijf Wouters",
  installerVat: "BE 0477.385.120",
  parts: [
    { partNumber: "NW-P-OATS", description: "Outdoor air temperature sensor", amount: 46 },
    { partNumber: null, description: null, amount: null }
  ],
  labourHours: 1,
  totalAmount: 312,
  invoiceNumber: "IW-26-0098"
}

const geo10: WarrantyClaim = {
  ...aqua9,
  submitterName: "Lotte Jacobs",
  submitterEmail: "lotte.jacobs@skynet.example",
  submitterPhone: null,
  siteAddress: "Hoogstraat 5, 2800 Mechelen",
  model: "Noordwind Geo 10",
  serialNumber: null,
  installDate: "2023-04-11",
  failureDate: "2026-10-30",
  errorCode: "E21",
  faultDescription: "Low pressure alarm, brine circuit pressure dropping",
  installerName: "GeoWarm Mechelen",
  installerVat: "BE 0698.551.207",
  parts: [
    { partNumber: "NW-P-COMPGEO", description: "Compressor (ground source)", amount: 1290 },
    { partNumber: null, description: null, amount: null }
  ],
  labourHours: 3,
  totalAmount: 640,
  invoiceNumber: null
}

const fixtures: ReadonlyArray<Fixture> = [
  {
    id: "clm-26-0412",
    fileName: "garantie-aanvraag-vandenbroeck.pdf",
    receivedMinutesAgo: 197,
    state: "waiting_review",
    values: aqua9,
    confidence: { serialNumber: 0.64, siteAddress: 0.83, "parts.1.amount": 0.86, installerVat: 0.91 },
    rules: passAll({
      R1: { status: "unknown", message: "Serial number read with low confidence; check digit cannot be trusted." },
      R3: { status: "unknown", message: "No registered asset found for this serial at Kerkstraat 41." }
    }),
    decision: {
      outcome: "review",
      reasons: [
        { code: "low_confidence", subject: "serialNumber", message: "Serial number confidence 0.64 is below 0.80." },
        { code: "rule_unknown", subject: "R3", message: "Asset registration could not be confirmed." },
        {
          code: "amount_over_auto_limit",
          subject: "totalAmount",
          message: "EUR 1,240.50 exceeds the EUR 500 auto-approve limit."
        }
      ],
      requiresSecondApproval: false
    },
    flags: flags(true),
    waitingMinutes: 192,
    deadline: { minutes: 1248, kind: "escalation" },
    assignee: "hanne",
    finalOutcome: null,
    timeline: [
      ...intakeEvents(197),
      ev(196, "decision", "Sent to review", "low_confidence, rule_unknown, amount_over_auto_limit"),
      ev(196, "wait_started", "Waiting for a handler", "Assigned to Hanne"),
      ev(76, "reminder_sent", "Reminder sent to Hanne", "No action after 2 hours")
    ]
  },
  {
    id: "clm-26-0409",
    fileName: "demande-garantie-lambert.pdf",
    receivedMinutesAgo: 1460,
    state: "waiting_second_approval",
    values: combi28,
    confidence: { "parts.0.partNumber": 0.88 },
    rules: passAll(),
    decision: {
      outcome: "review",
      reasons: [
        {
          code: "amount_over_auto_limit",
          subject: "totalAmount",
          message: "EUR 1,890.00 exceeds the EUR 500 auto-approve limit."
        },
        {
          code: "four_eyes_required",
          subject: "totalAmount",
          message: "Above EUR 1,500 a manager must approve as well."
        }
      ],
      requiresSecondApproval: true
    },
    flags: flags(),
    waitingMinutes: 47,
    deadline: { minutes: 73, kind: "reminder" },
    assignee: "mathieu",
    finalOutcome: null,
    firstApprovalBy: "hanne",
    timeline: [
      ...intakeEvents(1460),
      ev(1459, "decision", "Sent to review", "amount_over_auto_limit, four_eyes_required"),
      ev(1459, "wait_started", "Waiting for a handler", "Assigned to Hanne"),
      ev(47, "human_action", "Approved by Hanne", "First approval", "hanne"),
      ev(47, "wait_started", "Waiting for second approval", "Assigned to Mathieu")
    ]
  },
  {
    id: "clm-26-0405",
    fileName: "scan_2026-11-21_0912.pdf",
    receivedMinutesAgo: 1700,
    state: "waiting_review",
    values: d450,
    rules: passAll({
      R4: { status: "fail", message: "Installed 2018-09-12: the 5-year warranty ended 2023-09-12." }
    }),
    decision: {
      outcome: "suggest_reject",
      reasons: [{ code: "out_of_warranty", subject: "R4", message: "Failure is 3 years after the warranty ended." }],
      requiresSecondApproval: false
    },
    flags: flags(true, true),
    waitingMinutes: 1690,
    deadline: { minutes: 2630, kind: "stale" },
    assignee: "hanne",
    finalOutcome: null,
    timeline: [
      ...intakeEvents(1700),
      ev(1690, "decision", "Suggested reject", "out_of_warranty"),
      ev(1690, "wait_started", "Waiting for a handler", "Assigned to Hanne"),
      ev(1570, "reminder_sent", "Reminder sent to Hanne"),
      ev(250, "escalated", "Escalated to Mathieu", "No action within 24 hours")
    ]
  },
  {
    id: "clm-26-0398",
    fileName: "claim-peeters.pdf",
    receivedMinutesAgo: 3020,
    state: "closed",
    values: aqua6,
    rules: passAll(),
    decision: { outcome: "auto_approve", reasons: [], requiresSecondApproval: false },
    flags: flags(),
    waitingMinutes: null,
    deadline: null,
    assignee: null,
    finalOutcome: "approved",
    closeReason: "Auto-approved: all rules pass, amount within limit",
    crmCaseId: "CRM-104882",
    timeline: [
      ...intakeEvents(3020),
      ev(3019, "decision", "Auto-approved"),
      ev(3019, "crm_case", "CRM case created", "CRM-104882"),
      ev(3018, "email", "Confirmation sent to claimant", "Language: NL"),
      ev(3018, "closed", "Closed as approved")
    ]
  },
  {
    id: "clm-26-0401",
    fileName: "garantie-jacobs.jpg",
    receivedMinutesAgo: 2400,
    state: "waiting_info",
    values: geo10,
    confidence: { faultDescription: 0.78 },
    rules: passAll({
      R1: { status: "unknown", message: "No serial number on the form." },
      R3: { status: "unknown", message: "Cannot look up the asset without a serial number." },
      R5: { status: "unknown", message: "Duplicate check needs a serial number." }
    }),
    decision: {
      outcome: "review",
      reasons: [
        { code: "missing_field", subject: "serialNumber", message: "Serial number is required." },
        { code: "rule_unknown", subject: "R1", message: "Serial number rules could not run." }
      ],
      requiresSecondApproval: false
    },
    flags: flags(true, false, true),
    waitingMinutes: 2300,
    deadline: null,
    assignee: "hanne",
    finalOutcome: null,
    timeline: [
      ...intakeEvents(2400),
      ev(2399, "decision", "Sent to review", "missing_field"),
      ev(2310, "human_action", "Requested info", "Please send a photo of the type plate", "hanne"),
      ev(2310, "email", "Info request sent to claimant"),
      ev(2310, "wait_started", "Waiting for the claimant"),
      ev(870, "reminder_sent", "Reminder sent to claimant"),
      ev(30, "stale", "Marked stale", "No reply within 36 hours")
    ]
  },
  {
    id: "clm-26-0413",
    fileName: "IMG_4471.pdf",
    receivedMinutesAgo: 1,
    state: "extracting",
    values: null,
    rules: [],
    decision: null,
    flags: flags(),
    waitingMinutes: null,
    deadline: null,
    assignee: null,
    finalOutcome: null,
    classification: { documentType: "claim_form", confidence: 0.97, reason: "Calora WC-3 form header" },
    timeline: [
      ev(1, "received", "Document received", "Uploaded via the intake page"),
      ev(0.8, "step", "Pages prepared", "1 page, 150 dpi"),
      ev(0.6, "ai_call", "Classified as claim form", "confidence 0.97", "system", aiCall(1720, 2280, 110, 0.0081))
    ]
  },
  {
    id: "clm-26-0396",
    fileName: "factuur-2026-1043.pdf",
    receivedMinutesAgo: 4300,
    state: "closed",
    values: null,
    rules: [],
    decision: null,
    flags: flags(),
    waitingMinutes: null,
    deadline: null,
    assignee: null,
    finalOutcome: "not_a_claim",
    closeReason: "Document is an invoice, not a claim",
    classification: { documentType: "invoice", confidence: 0.94, reason: "Invoice layout, no claim form fields" },
    timeline: [
      ev(4300, "received", "Document received"),
      ev(4299.5, "ai_call", "Classified as invoice", "confidence 0.94", "system", aiCall(1650, 2200, 95, 0.0078)),
      ev(4299, "closed", "Closed as not a claim")
    ]
  }
]

/** The fixtures in `ClaimDetail`'s encoded form. */
export const claimFixtures = fixtures.map((f) => {
  const extraction =
    f.values === null ? null : { strategy: "A", values: f.values, evidence: evidenceFor(f.values, f.confidence ?? {}) }
  return {
    summary: {
      id: f.id,
      receivedAt: ago(f.receivedMinutesAgo),
      fileName: f.fileName,
      submitterName: f.values?.submitterName ?? null,
      brand: f.values?.brand ?? null,
      model: f.values?.model ?? null,
      totalAmount: f.values?.totalAmount ?? null,
      decision: (f.decision as { outcome: string } | null)?.outcome ?? null,
      state: f.state,
      flags: f.flags,
      waitingSince: f.waitingMinutes === null ? null : ago(f.waitingMinutes),
      nextDeadline: f.deadline === null ? null : ahead(f.deadline.minutes),
      nextDeadlineKind: f.deadline?.kind ?? null,
      assignee: f.assignee,
      finalOutcome: f.finalOutcome
    },
    mediaType: f.fileName.endsWith(".jpg") ? "image/jpeg" : "application/pdf",
    sha256: `${f.id.replace(/\D/g, "")}`.padEnd(64, "a3f9"),
    pages: [{ page: 1, width: 1240, height: 1754 }],
    classification:
      f.classification ??
      (f.values === null ? null : { documentType: "claim_form", confidence: 0.98, reason: "Calora WC-3 form header" }),
    extraction,
    rules: f.rules,
    decision: f.decision,
    firstApprovalBy: f.firstApprovalBy ?? null,
    closeReason: f.closeReason ?? null,
    crmCaseId: f.crmCaseId ?? null,
    corrections: [],
    timeline: f.timeline,
    traceUrl: null,
    totalCostUsd: f.values === null ? 0.0081 : 0.0377
  }
})
