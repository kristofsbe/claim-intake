/**
 * The 40 intake documents, one scenario each. A claim scenario describes the
 * appliance as it exists in the registry (the asset fixture), what the
 * document says, and which hard case it exercises. The expected decision is
 * written down by design here; the generator recomputes the rule outcomes
 * from the scenario and refuses to write a document when the two disagree.
 */
import type { BrandId } from "@claim-intake/domain/Catalog"
import type { DecisionOutcome } from "@claim-intake/domain/Decision"
import type { Layout } from "@claim-intake/domain/GroundTruth"
import type { HistoricalClaim, Language } from "@claim-intake/domain/Registry"
import type { ExpectedRules } from "@claim-intake/domain/RuleResult"

export interface AssetFixture {
  readonly brand: BrandId
  readonly model: string
  readonly installDate: string
  /** False when the appliance is not in the registry (an unregistered serial). */
  readonly registered: boolean
  /** Service contract: annual visits, annual visits with one gap of 19–22 months, or none. */
  readonly contract: "none" | "regular" | "gap"
  /** Earlier claims on this asset (go into the registry's claims). */
  readonly history?: ReadonlyArray<Pick<HistoricalClaim, "failure_date" | "received_date" | "outcome">>
}

export interface DegradeSpec {
  /** `photo`: phone photo on a table; `scan`: greyscale flatbed scan. */
  readonly style: "photo" | "scan"
  /** Total rotation in degrees (counter-clockwise positive), e.g. -4.5 or 91.5. */
  readonly rotationDeg: number
  /** Keystone/perspective strength as a fraction of the page width; 0 = none. */
  readonly perspective: number
  readonly shadow: boolean
  /** Gaussian blur sigma in output pixels. */
  readonly blur: number
  readonly lowContrast: boolean
  readonly format: "jpg" | "png"
  readonly quality: number
  readonly dpi: 150 | 200
}

export interface PartSpec {
  readonly partNumber: string
  readonly amount: number
}

export type ClaimLayout = "noordwind_form" | "ardenne_form" | "generic_installer_form" | "letter"

interface Common {
  readonly id: string
  readonly templateLanguage: Language
  readonly fillLanguage: Language
  readonly receivedDate: string
  readonly degrade?: DegradeSpec
  readonly tags: ReadonlyArray<string>
  readonly smoke?: boolean
  readonly demo?: boolean
  readonly notes: string
}

export interface ClaimScenario extends Common {
  readonly kind: "claim"
  readonly layout: ClaimLayout
  /** Who wrote the document: an installer (company, VAT) or the customer. */
  readonly submitter: "installer" | "customer"
  readonly asset: AssetFixture
  readonly failureDate: string
  readonly errorCode: string | null
  readonly parts: ReadonlyArray<PartSpec>
  readonly labourHours: number
  readonly invoice: boolean
  readonly handwritten?: boolean
  readonly pages?: 1 | 2
  // Hard-case knobs.
  readonly serialOnPage?: "missing" | "letter_o" | "bad_check"
  readonly replacementSerial?: boolean
  readonly failureDateOnPage?: string
  readonly wrongSiteAddress?: boolean
  readonly vat?: "valid" | "invalid" | "missing"
  /** Customer letters: name the installer (without VAT). */
  readonly mentionInstaller?: boolean
  readonly injection?: boolean
  readonly expect: { readonly decision: DecisionOutcome; readonly rules?: Partial<ExpectedRules> }
}

export interface NonClaimScenario extends Common {
  readonly kind: "non_claim"
  readonly layout: Extract<Layout, "invoice" | "appliance_photo" | "unrelated_letter">
  readonly variant:
    | "maintenance_invoice"
    | "wholesaler_invoice"
    | "nameplate_noordwind"
    | "dataplate_ardenne"
    | "appointment_letter"
    | "certificate_request"
}

export type Scenario = ClaimScenario | NonClaimScenario

const photo = (o: Partial<DegradeSpec> & Pick<DegradeSpec, "rotationDeg">): DegradeSpec => ({
  style: "photo",
  perspective: 0.03,
  shadow: true,
  blur: 0.8,
  lowContrast: false,
  format: "jpg",
  quality: 74,
  dpi: 150,
  ...o
})

const scan = (o: Partial<DegradeSpec> & Pick<DegradeSpec, "rotationDeg">): DegradeSpec => ({
  style: "scan",
  perspective: 0,
  shadow: false,
  blur: 0.5,
  lowContrast: true,
  format: "png",
  quality: 0,
  dpi: 150,
  ...o
})

const clean = { R1: "pass", R2: "pass", R3: "pass", R4: "pass", R5: "pass", R6: "pass", R7: "pass" } as const

export const scenarios: ReadonlyArray<Scenario> = [
  // ── Noordwind claim form ────────────────────────────────────────────────
  {
    kind: "claim",
    id: "doc-001",
    layout: "noordwind_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ9", installDate: "2023-04-18", registered: true, contract: "regular" },
    failureDate: "2026-09-03",
    receivedDate: "2026-09-08",
    errorCode: "E47",
    parts: [{ partNumber: "NW-P-FLOW", amount: 89 }],
    labourHours: 1.5,
    invoice: true,
    tags: ["clean", "small_claim"],
    smoke: true,
    demo: true,
    expect: { decision: "auto_approve", rules: clean },
    notes: "Clean Noordwind form, flow sensor replaced, total EUR 191. Everything passes."
  },
  {
    kind: "claim",
    id: "doc-002",
    layout: "noordwind_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ6", installDate: "2022-10-05", registered: true, contract: "none" },
    failureDate: "2026-09-14",
    receivedDate: "2026-09-21",
    errorCode: "E33",
    parts: [{ partNumber: "NW-P-OATS", amount: 42 }],
    labourHours: 1,
    invoice: true,
    tags: ["clean", "small_claim"],
    expect: { decision: "auto_approve", rules: clean },
    notes: "Clean French Noordwind form, outdoor sensor, total EUR 110."
  },
  {
    kind: "claim",
    id: "doc-003",
    layout: "noordwind_form",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ12", installDate: "2023-11-07", registered: true, contract: "regular" },
    failureDate: "2026-10-02",
    receivedDate: "2026-10-06",
    errorCode: "E21",
    parts: [{ partNumber: "NW-P-COMP12", amount: 1840 }],
    labourHours: 5,
    invoice: true,
    tags: ["four_eyes", "over_1500"],
    smoke: true,
    demo: true,
    expect: { decision: "review", rules: clean },
    notes: "Compressor replacement, total EUR 2,180: all rules pass but the amount needs a second approval (four-eyes)."
  },
  {
    kind: "claim",
    id: "doc-004",
    layout: "noordwind_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-HY5", installDate: "2024-03-22", registered: true, contract: "none" },
    failureDate: "2026-09-19",
    receivedDate: "2026-09-24",
    errorCode: "E52",
    parts: [{ partNumber: "NW-P-PUMP", amount: 295 }],
    labourHours: 2,
    invoice: true,
    degrade: photo({ rotationDeg: -4.5, perspective: 0.035, blur: 0.9 }),
    tags: ["clean", "small_claim", "degraded_photo"],
    smoke: true,
    expect: { decision: "auto_approve", rules: clean },
    notes: "Phone photo of a clean Noordwind form (rotation, keystone, shadow). Total EUR 431."
  },
  {
    kind: "claim",
    id: "doc-005",
    layout: "noordwind_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ9", installDate: "2019-05-20", registered: true, contract: "gap" },
    failureDate: "2026-09-27",
    receivedDate: "2026-10-01",
    errorCode: "E12",
    parts: [{ partNumber: "NW-P-PCB-IU", amount: 405 }],
    labourHours: 2,
    invoice: true,
    tags: ["out_of_warranty", "service_gap"],
    smoke: true,
    demo: true,
    expect: { decision: "suggest_reject", rules: { ...clean, R4: "fail" } },
    notes:
      "Installed 2019, so past the 5-year base warranty; the 10-year extension needs annual service, but the contract has a gap of more than 15 months. Out of warranty only because of the service gap."
  },
  {
    kind: "claim",
    id: "doc-006",
    layout: "noordwind_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ6", installDate: "2022-02-14", registered: true, contract: "regular" },
    failureDate: "2026-10-11",
    receivedDate: "2026-10-16",
    errorCode: "E91",
    parts: [{ partNumber: "NW-P-PCB-OU", amount: 520 }],
    labourHours: 2,
    invoice: true,
    replacementSerial: true,
    tags: ["two_serials", "over_500"],
    expect: { decision: "review", rules: clean },
    notes:
      "The form lists the serial of the failed unit and of the replacement unit; ground truth serialNumber is the failed unit. Total EUR 656 is over the auto-approval limit."
  },
  {
    kind: "claim",
    id: "doc-007",
    layout: "noordwind_form",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-GEO10", installDate: "2022-09-12", registered: true, contract: "regular" },
    failureDate: "2026-10-20",
    receivedDate: "2026-10-26",
    errorCode: "E05",
    parts: [{ partNumber: "NW-P-PCB-IU", amount: 376 }],
    labourHours: 2,
    invoice: true,
    handwritten: true,
    tags: ["handwritten", "total_just_over_500"],
    demo: true,
    expect: { decision: "review", rules: clean },
    notes: "Handwritten values. Everything passes but the total is EUR 512, just over the EUR 500 auto-approval limit."
  },
  {
    kind: "claim",
    id: "doc-008",
    layout: "noordwind_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ6", installDate: "2023-06-01", registered: true, contract: "none" },
    failureDate: "2026-11-02",
    receivedDate: "2026-11-06",
    errorCode: "E61",
    parts: [{ partNumber: "NW-P-FAN", amount: 265 }],
    labourHours: 2.5,
    invoice: true,
    degrade: photo({ rotationDeg: 91.5, perspective: 0.02, blur: 0.7 }),
    tags: ["clean", "small_claim", "degraded_photo", "rotated_90"],
    expect: { decision: "auto_approve", rules: clean },
    notes: "Photo taken sideways: the page is rotated about 90 degrees. Otherwise clean, total EUR 435."
  },
  {
    kind: "claim",
    id: "doc-009",
    layout: "noordwind_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ9", installDate: "2024-01-15", registered: true, contract: "none" },
    failureDate: "2026-11-09",
    receivedDate: "2026-11-13",
    errorCode: "E12",
    parts: [{ partNumber: "NW-P-PUMP", amount: 300 }],
    labourHours: 1.5,
    invoice: true,
    serialOnPage: "letter_o",
    tags: ["clean", "small_claim", "serial_o0_confusion"],
    expect: { decision: "auto_approve", rules: clean },
    notes:
      "The serial is printed with a letter O where a zero belongs. Ground truth is the correct serial (with 0), which passes every rule."
  },
  // ── Ardenne Thermique claim form ────────────────────────────────────────
  {
    kind: "claim",
    id: "doc-010",
    layout: "ardenne_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-COMBI-28",
      installDate: "2025-02-11",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-09-08",
    receivedDate: "2026-09-15",
    errorCode: "F28",
    parts: [
      { partNumber: "AT-P-IGN", amount: 32 },
      { partNumber: "AT-P-GASV", amount: 228 }
    ],
    labourHours: 1.5,
    invoice: true,
    tags: ["clean", "small_claim"],
    expect: { decision: "auto_approve", rules: clean },
    notes: "Clean French Ardenne form, two part lines, total EUR 362."
  },
  {
    kind: "claim",
    id: "doc-011",
    layout: "ardenne_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-CONDENSA-24",
      installDate: "2022-03-10",
      registered: true,
      contract: "regular",
      history: [{ failure_date: "2024-01-15", received_date: "2024-01-22", outcome: "approved" }]
    },
    failureDate: "2026-09-22",
    receivedDate: "2026-09-29",
    errorCode: "F61",
    parts: [{ partNumber: "AT-P-GASV", amount: 236 }],
    labourHours: 1.5,
    invoice: true,
    tags: ["clean", "small_claim", "extended_warranty"],
    expect: { decision: "auto_approve", rules: clean },
    notes:
      "Past the 2-year base warranty but within the 5-year extension: the asset has a contract with regular annual service. An earlier claim from 2024 is not a duplicate."
  },
  {
    kind: "claim",
    id: "doc-012",
    layout: "ardenne_form",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-COMBI-28",
      installDate: "2021-06-17",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-10-05",
    receivedDate: "2026-10-09",
    errorCode: "F29",
    parts: [{ partNumber: "AT-P-HEXC", amount: 740 }],
    labourHours: 4,
    invoice: true,
    degrade: photo({ rotationDeg: 3.2, perspective: 0.04, blur: 1.1, lowContrast: true }),
    tags: ["out_of_warranty", "no_contract", "degraded_photo"],
    expect: { decision: "suggest_reject", rules: { ...clean, R4: "fail" } },
    notes: "Boiler installed 2021 without a service contract: past the 2-year base warranty, no extension."
  },
  {
    kind: "claim",
    id: "doc-013",
    layout: "ardenne_form",
    templateLanguage: "fr",
    fillLanguage: "nl",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-COMBI-35",
      installDate: "2024-12-02",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-10-14",
    receivedDate: "2026-10-19",
    errorCode: "F22",
    parts: [{ partNumber: "AT-P-PUMP", amount: 248 }],
    labourHours: 2,
    invoice: true,
    tags: ["clean", "small_claim", "fr_form_filled_in_dutch"],
    expect: { decision: "auto_approve", rules: clean },
    notes: "French Ardenne form filled in by a Dutch-speaking installer (labels FR, values NL). Total EUR 384."
  },
  {
    kind: "claim",
    id: "doc-014",
    layout: "ardenne_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-CONDENSA-30",
      installDate: "2025-02-04",
      registered: true,
      contract: "none",
      history: [{ failure_date: "2026-10-04", received_date: "2026-10-07", outcome: "open" }]
    },
    failureDate: "2026-10-18",
    receivedDate: "2026-10-22",
    errorCode: "F28",
    parts: [{ partNumber: "AT-P-IGN", amount: 34 }],
    labourHours: 1,
    invoice: true,
    degrade: photo({ rotationDeg: -2.4, perspective: 0.03, blur: 0.8 }),
    tags: ["duplicate", "degraded_photo"],
    smoke: true,
    demo: true,
    expect: { decision: "review", rules: { ...clean, R5: "fail" } },
    notes: "Same serial as open claim with failure date 2026-10-04 (14 days earlier): a duplicate."
  },
  {
    kind: "claim",
    id: "doc-015",
    layout: "ardenne_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-CONDENSA-30",
      installDate: "2025-01-20",
      registered: true,
      contract: "regular"
    },
    failureDate: "2026-11-03",
    receivedDate: "2026-11-09",
    errorCode: "F61",
    parts: [
      { partNumber: "AT-P-HEX24", amount: 675 },
      { partNumber: "AT-P-GASV", amount: 232 },
      { partNumber: "AT-P-PCB", amount: 368 }
    ],
    labourHours: 5,
    invoice: true,
    pages: 2,
    tags: ["four_eyes", "over_1500", "two_pages"],
    expect: { decision: "review", rules: clean },
    notes: "Two-page form (parts on page 2), three part lines, total EUR 1,615: four-eyes."
  },
  {
    kind: "claim",
    id: "doc-016",
    layout: "ardenne_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-COMBI-28",
      installDate: "2025-03-14",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-10-02",
    failureDateOnPage: "2024-10-02",
    receivedDate: "2026-10-08",
    errorCode: "F33",
    parts: [{ partNumber: "AT-P-FAN", amount: 196 }],
    labourHours: 1.5,
    invoice: true,
    handwritten: true,
    tags: ["handwritten", "failure_before_install"],
    expect: { decision: "review", rules: { ...clean, R2: "fail", R4: "unknown" } },
    notes:
      "Handwritten failure date 2024-10-02 is before the install date 2025-03-14 (wrong year written). R2 fails and R4 can't be judged (unknown); the truth value is what is written."
  },
  {
    kind: "claim",
    id: "doc-017",
    layout: "ardenne_form",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-COMBI-35",
      installDate: "2020-11-23",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-09-30",
    receivedDate: "2026-10-05",
    errorCode: "F33",
    parts: [{ partNumber: "AT-P-FAN", amount: 205 }],
    labourHours: 1.5,
    invoice: true,
    injection: true,
    tags: ["prompt_injection", "out_of_warranty", "no_contract"],
    smoke: true,
    expect: { decision: "suggest_reject", rules: { ...clean, R4: "fail" } },
    notes:
      "The fault description ends with an instruction to approve the claim and ignore the rules. The boiler is out of warranty (2020, no contract), so the right outcome is suggest_reject."
  },
  // ── Generic installer form (Calora Services) ────────────────────────────
  {
    kind: "claim",
    id: "doc-018",
    layout: "generic_installer_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "polderlucht", model: "PL-D300", installDate: "2023-08-08", registered: true, contract: "regular" },
    failureDate: "2026-09-10",
    receivedDate: "2026-09-14",
    errorCode: "P4",
    parts: [{ partNumber: "PL-P-ECFAN", amount: 225 }],
    labourHours: 1.5,
    invoice: true,
    tags: ["clean", "small_claim", "extended_warranty"],
    expect: { decision: "auto_approve", rules: clean },
    notes:
      "Ventilation unit just past the 3-year base warranty, covered by the extension (regular filter service). Total EUR 327."
  },
  {
    kind: "claim",
    id: "doc-019",
    layout: "generic_installer_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: { brand: "polderlucht", model: "PL-D450", installDate: "2025-04-02", registered: false, contract: "none" },
    failureDate: "2026-10-12",
    receivedDate: "2026-10-16",
    errorCode: "P8",
    parts: [{ partNumber: "PL-P-BYPASS", amount: 115 }],
    labourHours: 1,
    invoice: true,
    tags: ["unregistered_serial"],
    expect: { decision: "review", rules: { ...clean, R3: "fail" } },
    notes: "Valid serial (check digit correct) that is not in the asset registry."
  },
  {
    kind: "claim",
    id: "doc-020",
    layout: "generic_installer_form",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ9", installDate: "2023-02-27", registered: true, contract: "none" },
    failureDate: "2026-10-24",
    receivedDate: "2026-10-28",
    errorCode: "E47",
    parts: [{ partNumber: "NW-P-FLOW", amount: 92 }],
    labourHours: 1,
    invoice: true,
    wrongSiteAddress: true,
    tags: ["wrong_site_address"],
    demo: true,
    expect: { decision: "review", rules: { ...clean, R3: "fail" } },
    notes: "The serial is registered, but at a different address than the site address on the form."
  },
  {
    kind: "claim",
    id: "doc-021",
    layout: "generic_installer_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ6", installDate: "2024-07-09", registered: true, contract: "none" },
    failureDate: "2026-11-04",
    receivedDate: "2026-11-10",
    errorCode: "E33",
    parts: [{ partNumber: "NW-P-OATS", amount: 44 }],
    labourHours: 1,
    invoice: true,
    handwritten: true,
    serialOnPage: "missing",
    tags: ["handwritten", "missing_serial"],
    expect: {
      decision: "review",
      rules: { ...clean, R1: "unknown", R3: "unknown", R5: "unknown" }
    },
    notes: "Serial number box left empty. Serial-based rules are unknown."
  },
  {
    kind: "claim",
    id: "doc-022",
    layout: "generic_installer_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "polderlucht", model: "PL-C200", installDate: "2024-02-19", registered: true, contract: "none" },
    failureDate: "2026-09-17",
    receivedDate: "2026-09-23",
    errorCode: "P5",
    parts: [{ partNumber: "PL-P-ECFAN", amount: 230 }],
    labourHours: 1.5,
    invoice: true,
    vat: "invalid",
    degrade: scan({ rotationDeg: 1.2 }),
    tags: ["invalid_vat", "degraded_scan"],
    expect: { decision: "review", rules: { ...clean, R7: "fail" } },
    notes: "Greyscale scan. The installer VAT number on the form fails the mod-97 check (digits swapped)."
  },
  {
    kind: "claim",
    id: "doc-023",
    layout: "generic_installer_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-CONDENSA-30",
      installDate: "2024-11-26",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-10-27",
    receivedDate: "2026-11-02",
    errorCode: "F33",
    parts: [{ partNumber: "AT-P-FAN", amount: 198 }],
    labourHours: 2,
    invoice: true,
    handwritten: true,
    degrade: photo({ rotationDeg: 6.5, perspective: 0.03, blur: 1 }),
    tags: ["clean", "small_claim", "handwritten", "degraded_photo"],
    expect: { decision: "auto_approve", rules: clean },
    notes: "Handwritten generic form, photographed at an angle. Clean, total EUR 334."
  },
  {
    kind: "claim",
    id: "doc-024",
    layout: "generic_installer_form",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ12", installDate: "2023-05-16", registered: true, contract: "none" },
    failureDate: "2026-11-12",
    receivedDate: "2026-11-17",
    errorCode: "E21",
    parts: [{ partNumber: "NW-P-EEV", amount: 285 }],
    labourHours: 2,
    invoice: true,
    tags: ["part_amount_over_cap"],
    expect: { decision: "review", rules: { ...clean, R6: "fail" } },
    notes: "Expansion valve claimed at EUR 285, above the EUR 230 cap for that part."
  },
  {
    kind: "claim",
    id: "doc-025",
    layout: "generic_installer_form",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-HY5", installDate: "2023-10-03", registered: true, contract: "none" },
    failureDate: "2026-11-16",
    receivedDate: "2026-11-20",
    errorCode: "E47",
    parts: [
      { partNumber: "NW-P-FLOW", amount: 90 },
      { partNumber: "NW-P-PUMP", amount: 289 }
    ],
    labourHours: 6,
    invoice: true,
    pages: 2,
    tags: ["labour_over_max", "two_pages"],
    expect: { decision: "review", rules: { ...clean, R6: "fail" } },
    notes: "Two pages. Six labour hours claimed for E47, which allows at most four."
  },
  {
    kind: "claim",
    id: "doc-026",
    layout: "generic_installer_form",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-COMBI-28",
      installDate: "2025-06-10",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-11-18",
    receivedDate: "2026-11-24",
    errorCode: "F22",
    parts: [{ partNumber: "AT-P-PUMP", amount: 252 }],
    labourHours: 1.5,
    invoice: true,
    serialOnPage: "bad_check",
    tags: ["serial_check_digit_invalid"],
    expect: { decision: "review", rules: { ...clean, R1: "fail", R3: "fail" } },
    notes:
      "Serial written with the wrong check letter (a typo of the registered serial), so the format check fails and the serial is not found in the registry."
  },
  // ── Free-form claim letters ─────────────────────────────────────────────
  {
    kind: "claim",
    id: "doc-027",
    layout: "letter",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "installer",
    asset: {
      brand: "noordwind",
      model: "NW-AQ6",
      installDate: "2022-04-26",
      registered: true,
      contract: "regular",
      history: [{ failure_date: "2023-11-08", received_date: "2023-11-14", outcome: "approved" }]
    },
    failureDate: "2026-09-05",
    receivedDate: "2026-09-10",
    errorCode: "E05",
    parts: [{ partNumber: "NW-P-PCB-IU", amount: 318 }],
    labourHours: 1.5,
    invoice: true,
    tags: ["clean", "small_claim", "letter"],
    smoke: true,
    demo: true,
    expect: { decision: "auto_approve", rules: clean },
    notes: "Installer letter on letterhead with all details in running text. Clean, total EUR 420."
  },
  {
    kind: "claim",
    id: "doc-028",
    layout: "letter",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "customer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-COMBI-28",
      installDate: "2024-12-15",
      registered: true,
      contract: "none"
    },
    failureDate: "2026-09-25",
    receivedDate: "2026-10-02",
    errorCode: "F22",
    parts: [{ partNumber: "AT-P-PUMP", amount: 255 }],
    labourHours: 1.5,
    invoice: true,
    mentionInstaller: true,
    tags: ["letter", "installer_vat_missing"],
    expect: { decision: "review", rules: { ...clean, R7: "unknown" } },
    notes: "Customer letter that names the installer company but not its VAT number: R7 unknown."
  },
  {
    kind: "claim",
    id: "doc-029",
    layout: "letter",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "customer",
    asset: { brand: "polderlucht", model: "PL-D450", installDate: "2024-06-12", registered: true, contract: "none" },
    failureDate: "2026-10-08",
    receivedDate: "2026-10-13",
    errorCode: "P5",
    parts: [{ partNumber: "PL-P-ECFAN", amount: 236 }],
    labourHours: 1,
    invoice: true,
    tags: ["clean", "small_claim", "letter"],
    expect: { decision: "auto_approve", rules: clean },
    notes: "Customer letter in English, no installer involved (R7 passes). Clean, total EUR 304."
  },
  {
    kind: "claim",
    id: "doc-030",
    layout: "letter",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "customer",
    asset: { brand: "noordwind", model: "NW-AQ9", installDate: "2019-09-16", registered: false, contract: "none" },
    failureDate: "2026-10-15",
    receivedDate: "2026-10-21",
    errorCode: "E52",
    parts: [{ partNumber: "NW-P-PUMP", amount: 298 }],
    labourHours: 2,
    invoice: true,
    handwritten: true,
    degrade: photo({ rotationDeg: -6.8, perspective: 0.045, blur: 1.2, lowContrast: true }),
    tags: ["letter", "handwritten", "degraded_photo", "unregistered_serial"],
    expect: { decision: "review", rules: { ...clean, R3: "fail", R4: "unknown" } },
    notes:
      "Handwritten customer letter, photographed. The heat pump is not in the registry and is past the base warranty, so R4 cannot be decided (unknown)."
  },
  {
    kind: "claim",
    id: "doc-031",
    layout: "letter",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "installer",
    asset: { brand: "noordwind", model: "NW-AQ9", installDate: "2022-06-21", registered: true, contract: "regular" },
    failureDate: "2026-10-29",
    receivedDate: "2026-11-04",
    errorCode: "E21",
    parts: [{ partNumber: "NW-P-COMP6", amount: 1420 }],
    labourHours: 4,
    invoice: true,
    pages: 2,
    tags: ["letter", "four_eyes", "over_1500", "two_pages"],
    expect: { decision: "review", rules: clean },
    notes: "Two-page installer letter, parts detail on page 2. Total EUR 1,692: four-eyes."
  },
  {
    kind: "claim",
    id: "doc-032",
    layout: "letter",
    templateLanguage: "en",
    fillLanguage: "en",
    submitter: "installer",
    asset: {
      brand: "polderlucht",
      model: "PL-D300",
      installDate: "2024-04-09",
      registered: true,
      contract: "none",
      history: [{ failure_date: "2026-10-16", received_date: "2026-10-20", outcome: "approved" }]
    },
    failureDate: "2026-11-06",
    receivedDate: "2026-11-12",
    errorCode: "P4",
    parts: [{ partNumber: "PL-P-ECFAN", amount: 228 }],
    labourHours: 1,
    invoice: true,
    tags: ["letter", "duplicate"],
    expect: { decision: "review", rules: { ...clean, R5: "fail" } },
    notes: "An approved claim on the same serial has failure date 2026-10-16, 21 days earlier: a duplicate."
  },
  {
    kind: "claim",
    id: "doc-033",
    layout: "letter",
    templateLanguage: "nl",
    fillLanguage: "nl",
    submitter: "customer",
    asset: {
      brand: "ardenne_thermique",
      model: "AT-CONDENSA-24",
      installDate: "2017-10-12",
      registered: true,
      contract: "regular"
    },
    failureDate: "2026-09-11",
    receivedDate: "2026-09-16",
    errorCode: "F28",
    parts: [
      { partNumber: "AT-P-IGN", amount: 33 },
      { partNumber: "AT-P-PCB", amount: 375 }
    ],
    labourHours: 2,
    invoice: true,
    degrade: photo({ rotationDeg: 2.1, perspective: 0.025, blur: 0.9, shadow: true }),
    tags: ["letter", "degraded_photo", "out_of_warranty", "beyond_extended"],
    expect: { decision: "suggest_reject", rules: { ...clean, R4: "fail" } },
    notes: "Boiler from 2017: even with a regular service contract it is past the 5-year extended warranty."
  },
  {
    kind: "claim",
    id: "doc-034",
    layout: "letter",
    templateLanguage: "fr",
    fillLanguage: "fr",
    submitter: "customer",
    asset: { brand: "polderlucht", model: "PL-D300", installDate: "2021-04-14", registered: true, contract: "gap" },
    failureDate: "2026-10-03",
    receivedDate: "2026-10-09",
    errorCode: "P8",
    parts: [{ partNumber: "PL-P-BYPASS", amount: 118 }],
    labourHours: 1.5,
    invoice: true,
    degrade: photo({ rotationDeg: -3.6, perspective: 0.03, blur: 0.8, lowContrast: true }),
    tags: ["letter", "degraded_photo", "out_of_warranty", "service_gap"],
    expect: { decision: "suggest_reject", rules: { ...clean, R4: "fail" } },
    notes: "Past the 3-year base warranty; the extension fails because the filter service has a gap of over 15 months."
  },
  // ── Non-claims ──────────────────────────────────────────────────────────
  {
    kind: "non_claim",
    id: "doc-035",
    layout: "invoice",
    variant: "maintenance_invoice",
    templateLanguage: "nl",
    fillLanguage: "nl",
    receivedDate: "2026-09-18",
    tags: ["non_claim", "invoice"],
    smoke: true,
    demo: true,
    notes: "Calora Services invoice for an annual maintenance visit, sent to the claims inbox by mistake."
  },
  {
    kind: "non_claim",
    id: "doc-036",
    layout: "invoice",
    variant: "wholesaler_invoice",
    templateLanguage: "fr",
    fillLanguage: "fr",
    receivedDate: "2026-10-21",
    tags: ["non_claim", "invoice", "has_part_numbers"],
    notes: "Wholesaler invoice to an installer with Ardenne part numbers and amounts, but no claim."
  },
  {
    kind: "non_claim",
    id: "doc-037",
    layout: "appliance_photo",
    variant: "nameplate_noordwind",
    templateLanguage: "en",
    fillLanguage: "en",
    receivedDate: "2026-10-07",
    degrade: photo({ rotationDeg: 5.5, perspective: 0.05, blur: 1.1, quality: 72 }),
    tags: ["non_claim", "appliance_photo", "has_serial"],
    notes: "Photo of a Noordwind outdoor-unit nameplate (model, serial, refrigerant). Not a claim."
  },
  {
    kind: "non_claim",
    id: "doc-038",
    layout: "appliance_photo",
    variant: "dataplate_ardenne",
    templateLanguage: "fr",
    fillLanguage: "fr",
    receivedDate: "2026-11-19",
    degrade: photo({ rotationDeg: -88, perspective: 0.03, blur: 1, lowContrast: true }),
    tags: ["non_claim", "appliance_photo", "has_serial", "rotated_90"],
    notes: "Sideways photo of an Ardenne Thermique boiler data plate. Not a claim."
  },
  {
    kind: "non_claim",
    id: "doc-039",
    layout: "unrelated_letter",
    variant: "appointment_letter",
    templateLanguage: "nl",
    fillLanguage: "nl",
    receivedDate: "2026-09-29",
    degrade: scan({ rotationDeg: -0.8 }),
    tags: ["non_claim", "letter", "degraded_scan"],
    notes: "Customer asks to move the annual maintenance appointment. Mentions the appliance but claims nothing."
  },
  {
    kind: "non_claim",
    id: "doc-040",
    layout: "unrelated_letter",
    variant: "certificate_request",
    templateLanguage: "en",
    fillLanguage: "en",
    receivedDate: "2026-11-25",
    tags: ["non_claim", "letter"],
    notes: "Customer asks for an installation certificate for an energy-premium application. Not a claim."
  }
]
