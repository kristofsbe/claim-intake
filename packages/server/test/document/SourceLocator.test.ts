import { emptyClaim, type WarrantyClaim } from "@claim-intake/domain/WarrantyClaim"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import fc from "fast-check"
import { iou, unionBox } from "../../src/document/Geometry.ts"
import {
  amountVariants,
  dateVariants,
  fieldKind,
  locateFields,
  phoneVariants,
  SourceLocator
} from "../../src/document/SourceLocator.ts"
import { alignAll, canonicalId, tokenSetF1 } from "../../src/document/TextMatch.ts"
import { CHAR_W, LINE_H, rows, type Segment, syntheticDoc } from "./helpers/syntheticOcr.ts"

const claim = (values: Partial<WarrantyClaim>): WarrantyClaim => ({ ...emptyClaim, ...values })
const L = 0.08
const V = 0.35
const field = (label: string, value: string, key: string): ReadonlyArray<Segment> => [
  { text: label, x: L },
  { text: value, x: V, key }
]

describe("matching primitives", () => {
  it("canonicalId maps digit look-alikes", () => {
    expect(canonicalId("NW-2O23-OO45l2")).toBe(canonicalId("NW-2023-004512"))
    expect(canonicalId("BE 0123.456.789")).toBe("8E0123456789")
  })

  it("alignAll finds fuzzy substrings and skips free gaps", () => {
    const text = "NR 12345 X"
    const free = (j: number) => text[j] === " "
    const [best] = alignAll("12345X", text, 1, free)
    expect(best).toEqual({ distance: 0, start: 3, end: 10 })
    expect(alignAll("99999", text, 1)).toEqual([])
  })

  it("tokenSetF1 rewards coverage and penalises extra words", () => {
    const v = ["jan", "peeters"]
    expect(tokenSetF1(v, ["jan", "peeters"])).toBe(1)
    expect(tokenSetF1(v, ["naam", "jan", "peeters"])).toBeLessThan(1)
    expect(tokenSetF1(v, ["jan"])).toBeLessThan(0.7)
    expect(tokenSetF1(v, ["jan", "peetens"])).toBeGreaterThan(0.85)
  })
})

describe("printed forms", () => {
  it("dates", () => {
    const v = dateVariants("2024-03-02")
    for (const f of [
      "02/03/2024",
      "2/3/2024",
      "02/03/24",
      "2024-03-02",
      "2 maart 2024",
      "2 mars 2024",
      "march 2 2024",
      "2nd march 2024"
    ]) {
      expect(v).toContain(f)
    }
    expect(dateVariants("2024-03-01")).toContain("1er mars 2024")
  })

  it("amounts", () => {
    expect(amountVariants(1234.5)).toEqual(expect.arrayContaining(["1234,50", "1.234,50", "1234,5"]))
    expect(amountVariants(512)).toEqual(expect.arrayContaining(["512,00", "512"]))
  })

  it("phones", () => {
    expect(phoneVariants("+32 471 23 45 67")).toEqual(expect.arrayContaining(["32471234567", "0471234567"]))
    expect(phoneVariants("0471/23.45.67")).toEqual(expect.arrayContaining(["0471234567", "32471234567"]))
  })

  it("field kinds", () => {
    expect(fieldKind("serialNumber")).toBe("id")
    expect(fieldKind("parts.3.amount")).toBe("amount")
    expect(fieldKind("parts.0.description")).toBe("text")
    expect(fieldKind("submitterLanguage")).toBe("none")
    expect(fieldKind("nope")).toBe("none")
  })
})

describe("locateFields", () => {
  it("returns an entry for every field path, null for missing values", () => {
    const { doc } = syntheticDoc([rows([field("Naam:", "Jan Peeters", "name")])])
    const c = claim({
      submitterName: "Jan Peeters",
      submitterLanguage: "nl",
      serialNumber: "ZZ-999",
      parts: [{ partNumber: null, description: "Compressor", amount: 10 }]
    })
    const r = locateFields(doc, c)
    expect(Object.keys(r)).toHaveLength(18 + 3)
    expect(r.submitterName).not.toBeNull()
    expect(r.submitterLanguage).toBeNull()
    expect(r.serialNumber).toBeNull()
    expect(r["parts.0.partNumber"]).toBeNull()
    expect(r.brand).toBeNull()
  })

  it("tells install and failure dates apart by their labels", () => {
    const { doc, boxes } = syntheticDoc([
      rows([field("Datum defect:", "04-11-2024", "failure"), field("Installatiedatum:", "12/03/2021", "install")])
    ])
    const r = locateFields(doc, claim({ installDate: "2021-03-12", failureDate: "2024-11-04" }))
    expect(iou(r.installDate!.box, boxes.install!)).toBeGreaterThan(0.9)
    expect(iou(r.failureDate!.box, boxes.failure!)).toBeGreaterThan(0.9)
  })

  it("assigns equal dates to their own labelled occurrence", () => {
    const { doc, boxes } = syntheticDoc([
      rows([
        field("Date de la panne:", "5 mars 2024", "failure"),
        [{ text: "Facture 2024-03-05 réf. 12", x: L }],
        field("Date d'installation:", "05.03.2024", "install")
      ])
    ])
    const r = locateFields(doc, claim({ installDate: "2024-03-05", failureDate: "2024-03-05" }))
    expect(iou(r.installDate!.box, boxes.install!)).toBeGreaterThan(0.9)
    expect(iou(r.failureDate!.box, boxes.failure!)).toBeGreaterThan(0.9)
  })

  it("finds OCR-damaged identifiers and part-word matches", () => {
    const { doc, boxes } = syntheticDoc([
      rows([
        field("Serienummer:", "NW-2O23-OO45l2", "serial"),
        [{ text: "Factuur nr:F2024-0117", x: L, key: "invoiceLine" }],
        field("BTW:", "BE 0456.789.123", "vat")
      ])
    ])
    const r = locateFields(
      doc,
      claim({ serialNumber: "NW-2023-004512", invoiceNumber: "F2024-0117", installerVat: "BE0456789123" })
    )
    expect(iou(r.serialNumber!.box, boxes.serial!)).toBeGreaterThan(0.9)
    expect(r.serialNumber!.matchScore).toBe(1)
    expect(iou(r.installerVat!.box, boxes.vat!)).toBeGreaterThan(0.9)
    // The invoice number is glued to its label: the box covers the value part only.
    const inv = r.invoiceNumber!.box
    const line = boxes.invoiceLine!
    expect(inv.x).toBeGreaterThan(line.x + 0.05)
    expect(inv.x + inv.width).toBeCloseTo(line.x + line.width, 3)
  })

  it("matches amounts and hours in their printed forms", () => {
    const { doc, boxes } = syntheticDoc([
      rows([
        [{ text: "Er zijn 3 onderdelen vervangen op 4 plaatsen", x: L }],
        field("Arbeid:", "3,5 u", "hours"),
        [
          { text: "P-20417", x: L, key: "p0num" },
          { text: "Ventilatormotor", x: 0.25, key: "p0desc" },
          { text: "€ 512,00", x: 0.7, key: "p0amount" }
        ],
        field("Totaal excl. btw:", "€ 1.234,50", "total")
      ])
    ])
    const r = locateFields(
      doc,
      claim({
        labourHours: 3.5,
        totalAmount: 1234.5,
        parts: [{ partNumber: "P-20417", description: "Ventilatormotor", amount: 512 }]
      })
    )
    expect(iou(r.totalAmount!.box, boxes.total!)).toBeGreaterThan(0.5)
    expect(iou(r.labourHours!.box, { ...boxes.hours!, width: 0.027 })).toBeGreaterThan(0.5)
    expect(iou(r["parts.0.amount"]!.box, boxes.p0amount!)).toBeGreaterThan(0.5)
    expect(iou(r["parts.0.description"]!.box, boxes.p0desc!)).toBeGreaterThan(0.9)
    expect(iou(r["parts.0.partNumber"]!.box, boxes.p0num!)).toBeGreaterThan(0.9)
  })

  it("doesn't take an unlabelled bare number as labour hours", () => {
    const { doc } = syntheticDoc([rows([[{ text: "Er zijn 4 onderdelen vervangen", x: L }]])])
    expect(locateFields(doc, claim({ labourHours: 4 })).labourHours).toBeNull()
  })

  it("locates a multi-line address and a description containing the error code", () => {
    const { doc, boxes } = syntheticDoc([
      rows([
        field("Adres:", "Kerkstraat 12", "addr1"),
        [{ text: "9000 Gent", x: V, key: "addr2" }],
        field("Foutcode:", "E04", "code"),
        field("Omschrijving:", "Toestel geeft foutcode E04 en", "desc1"),
        [{ text: "verwarmt niet meer sinds vorige week.", x: V, key: "desc2" }]
      ])
    ])
    const r = locateFields(
      doc,
      claim({
        siteAddress: "Kerkstraat 12, 9000 Gent",
        errorCode: "E04",
        faultDescription: "Toestel geeft foutcode E04 en verwarmt niet meer sinds vorige week."
      })
    )
    expect(iou(r.siteAddress!.box, unionBox([boxes.addr1!, boxes.addr2!]))).toBeGreaterThan(0.9)
    expect(iou(r.errorCode!.box, boxes.code!)).toBeGreaterThan(0.9)
    expect(iou(r.faultDescription!.box, unionBox([boxes.desc1!, boxes.desc2!]))).toBeGreaterThan(0.9)
  })

  it("includes a separate currency sign in an amount's box", () => {
    const { doc, boxes } = syntheticDoc([rows([affixed("Totaal:", "€", "431,00", "", "total")])])
    const box = locateFields(doc, claim({ totalAmount: 431 })).totalAmount!.box
    expect(box.x).toBeCloseTo(V, 9)
    expect(box.x + box.width).toBeCloseTo(boxes.total!.x + boxes.total!.width, 9)
    expect(box.height).toBeCloseTo(LINE_H, 9)
  })

  it("returns null below the threshold", () => {
    const { doc } = syntheticDoc([rows([field("Naam:", "Marie Dubois", "name")])])
    expect(locateFields(doc, claim({ submitterName: "Jan Peeters" })).submitterName).toBeNull()
  })

  it.effect("is available as a service", () =>
    Effect.gen(function* () {
      const { doc } = syntheticDoc([rows([field("Naam:", "Jan Peeters", "name")])])
      const r = yield* (yield* SourceLocator).locate(doc, claim({ submitterName: "Jan Peeters" }))
      expect(r.submitterName?.matchScore).toBe(1)
    }).pipe(Effect.provide(SourceLocator.layer))
  )
})

// ---------------------------------------------------------------------------
// Property test on synthetic OCR documents

const pick = <T>(xs: ReadonlyArray<T>) => fc.constantFrom(...xs)
const firstNames = ["Jan", "Marie", "Jérôme", "Els", "Pieter", "Sofie", "Luc", "Anaïs", "Tom", "Nathalie"]
const lastNames = ["Peeters", "Dubois", "Janssens", "Van den Bossche", "Lambert", "De Smet", "Maes", "Lefèvre"]
const streets = ["Kerkstraat", "Rue de la Station", "Molenweg", "Avenue Louise", "Stationsplein", "Dorpsstraat"]
const cities = ["Gent", "Namur", "Leuven", "Liège", "Brugge", "Hasselt", "Mons"]
const words = [
  "toestel",
  "geeft",
  "lawaai",
  "buitenunit",
  "pompe",
  "chaleur",
  "bruit",
  "lekt",
  "water",
  "stopt",
  "the",
  "unit",
  "trips",
  "after",
  "minutes",
  "koud",
  "radiatoren"
]
const fillers = [
  "Calora Services",
  "Garantieformulier",
  "Pagina 1 van 1",
  "Handtekening",
  "Opmerkingen",
  "Datum ontvangst stempel"
]
const monthNames = [
  "januari",
  "februari",
  "maart",
  "april",
  "mei",
  "juni",
  "juli",
  "augustus",
  "september",
  "oktober",
  "november",
  "december"
]

const isoDate = fc
  .record({
    y: fc.integer({ min: 2015, max: 2025 }),
    m: fc.integer({ min: 1, max: 12 }),
    d: fc.integer({ min: 1, max: 28 })
  })
  .map(({ y, m, d }) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`)

const printDate = (iso: string, style: number) => {
  const [y, m, d] = iso.split("-") as [string, string, string]
  switch (style % 5) {
    case 0:
      return `${d}/${m}/${y}`
    case 1:
      return `${d}-${m}-${y}`
    case 2:
      return `${d}.${m}.${y}`
    case 3:
      return iso
    default:
      return `${Number(d)} ${monthNames[Number(m) - 1]} ${y}`
  }
}

/** A value with an optional currency/unit printed as separate words; the key covers the number only. */
const affixed = (label: string, prefix: string, value: string, suffix: string, key: string): ReadonlyArray<Segment> => {
  const valueX = prefix === "" ? V : V + (prefix.length + 1) * CHAR_W
  return [
    { text: label, x: L },
    ...(prefix === "" ? [] : [{ text: prefix, x: V }]),
    { text: value, x: valueX, key },
    ...(suffix === "" ? [] : [{ text: suffix, x: valueX + (value.length + 1) * CHAR_W }])
  ]
}

const printAmount = (label: string, v: number, style: number): ReadonlyArray<Segment> => {
  const [int, frac] = v.toFixed(2).split(".") as [string, string]
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  switch (style % 3) {
    case 0:
      return affixed(label, "€", `${grouped},${frac}`, "", "totalAmount")
    case 1:
      return affixed(label, "", `${int},${frac}`, "EUR", "totalAmount")
    default:
      return affixed(label, "", `€${int},${frac}`, "", "totalAmount")
  }
}

const scenario = fc.record({
  first: pick(firstNames),
  last: pick(lastNames),
  street: pick(streets),
  num: fc.integer({ min: 1, max: 250 }),
  postcode: fc.integer({ min: 1000, max: 9999 }),
  city: pick(cities),
  twoLineAddress: fc.boolean(),
  serial: fc.tuple(
    pick(["NW", "AR", "HP", "CX"]),
    fc.integer({ min: 2015, max: 2025 }),
    fc.integer({ min: 1, max: 999999 })
  ),
  damageSerial: fc.boolean(),
  install: isoDate,
  failure: isoDate,
  dateStyles: fc.tuple(fc.nat(), fc.nat()),
  errorCode: fc.tuple(pick(["E", "F", "A"]), fc.integer({ min: 1, max: 99 })),
  description: fc.array(pick(words), { minLength: 4, maxLength: 14 }),
  hours: fc.integer({ min: 1, max: 16 }).map((n) => n / 2),
  total: fc.integer({ min: 5000, max: 900000 }).map((c) => c / 100),
  amountStyle: fc.nat(),
  phone: fc.integer({ min: 10000000, max: 99999999 }),
  order: fc.array(fc.nat(), { minLength: 12, maxLength: 12 }),
  fillerCount: fc.integer({ min: 0, max: 5 })
})

describe("SourceLocator property (synthetic OCR)", () => {
  it("finds every placed value with IoU >= 0.5", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const serial = `${s.serial[0]}-${s.serial[1]}-${String(s.serial[2]).padStart(6, "0")}`
        const printedSerial = s.damageSerial ? serial.replace(/0/g, "O") : serial
        const phone = `04${String(s.phone).slice(0, 2)} ${String(s.phone).slice(2, 4)} ${String(s.phone).slice(4, 6)} ${String(s.phone).slice(6)}`
        const code = `${s.errorCode[0]}${String(s.errorCode[1]).padStart(2, "0")}`
        const desc = s.description.join(" ")
        const addr1 = `${s.street} ${s.num}`
        const addr2 = `${s.postcode} ${s.city}`
        const c = claim({
          submitterName: `${s.first} ${s.last}`,
          submitterPhone: phone,
          submitterEmail: `${s.first}.${s.last}@example.be`.toLowerCase().replace(/[^a-z.@]/g, ""),
          siteAddress: `${addr1}, ${addr2}`,
          serialNumber: serial,
          installDate: s.install,
          failureDate: s.failure,
          errorCode: code,
          faultDescription: desc,
          labourHours: s.hours,
          totalAmount: s.total
        })
        const blocks: Array<ReadonlyArray<ReadonlyArray<Segment>>> = [
          [field("Naam:", c.submitterName!, "submitterName")],
          [field("Telefoon:", phone, "submitterPhone")],
          [field("E-mail:", c.submitterEmail!, "submitterEmail")],
          s.twoLineAddress
            ? [field("Adres:", addr1, "addr1"), [{ text: addr2, x: V, key: "addr2" }]]
            : [field("Adres:", `${addr1}, ${addr2}`, "siteAddress")],
          [field("Serienummer:", printedSerial, "serialNumber")],
          [field("Installatiedatum:", printDate(s.install, s.dateStyles[0]), "installDate")],
          [field("Datum defect:", printDate(s.failure, s.dateStyles[1]), "failureDate")],
          [field("Foutcode:", code, "errorCode")],
          [field("Omschrijving:", desc, "faultDescription")],
          [affixed("Arbeidsuren:", "", String(s.hours).replace(".", ","), "u", "labourHours")],
          [printAmount("Totaal:", s.total, s.amountStyle)],
          Array.from({ length: s.fillerCount }, (_, i) => [{ text: fillers[i % fillers.length]!, x: L }])
        ]
        const ordered = blocks
          .map((b, i) => ({ b, k: s.order[i] ?? i }))
          .sort((a, b) => a.k - b.k)
          .flatMap((x) => x.b)
        const { doc, boxes } = syntheticDoc([rows(ordered, 0.04)])
        if (boxes.addr1 && boxes.addr2) boxes.siteAddress = unionBox([boxes.addr1, boxes.addr2])
        const r = locateFields(doc, c)
        for (const key of [
          "submitterName",
          "submitterPhone",
          "submitterEmail",
          "siteAddress",
          "serialNumber",
          "installDate",
          "failureDate",
          "errorCode",
          "faultDescription",
          "labourHours",
          "totalAmount"
        ]) {
          const found = r[key]
          expect(found, key).not.toBeNull()
          expect(iou(found!.box, boxes[key]!), key).toBeGreaterThanOrEqual(0.5)
        }
      }),
      { numRuns: 300 }
    )
  })
})
