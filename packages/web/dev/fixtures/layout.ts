/**
 * The layout of the fictional Calora claim form (form WC-3), in pixels on a
 * 1240×1754 page (A4 at 150 dpi). `make-pages.ts` draws it with ImageMagick and
 * the stub API derives each field's evidence box from the same cells, so the
 * highlight boxes line up with the drawn values.
 */
export const PAGE_WIDTH = 1240
export const PAGE_HEIGHT = 1754

/** Values are drawn in Liberation Mono: every glyph is 0.6em wide. */
export const VALUE_FONT_SIZE = 24
const CHAR_WIDTH = VALUE_FONT_SIZE * 0.6

export interface Cell {
  readonly path: string
  readonly label: string
  readonly x: number
  readonly y: number
  readonly width: number
}

export interface Section {
  readonly title: string
  readonly y: number
}

const L = 80
const R = 640
const HALF = 520

export const sections: ReadonlyArray<Section> = [
  { title: "1. Claimant  ·  Aanvrager  ·  Demandeur", y: 213 },
  { title: "2. Appliance  ·  Toestel  ·  Appareil", y: 505 },
  { title: "3. Dates and installer", y: 805 },
  { title: "4. Parts and labour", y: 1025 }
]

export const cells: ReadonlyArray<Cell> = [
  { path: "submitterName", label: "Name / Naam", x: L, y: 245, width: HALF },
  { path: "submitterCompany", label: "Company / Bedrijf", x: R, y: 245, width: HALF },
  { path: "submitterEmail", label: "Email", x: L, y: 325, width: HALF },
  { path: "submitterPhone", label: "Phone / Telefoon", x: R, y: 325, width: HALF },
  { path: "siteAddress", label: "Installation address / Installatieadres", x: L, y: 405, width: 880 },
  { path: "submitterLanguage", label: "Language", x: 990, y: 405, width: 170 },
  { path: "brand", label: "Brand / Merk", x: L, y: 545, width: HALF },
  { path: "model", label: "Model", x: R, y: 545, width: HALF },
  { path: "serialNumber", label: "Serial number / Serienummer", x: L, y: 625, width: HALF },
  { path: "errorCode", label: "Error code on display", x: R, y: 625, width: HALF },
  { path: "faultDescription", label: "Fault description / Omschrijving defect", x: L, y: 705, width: 1080 },
  { path: "installDate", label: "Installation date", x: L, y: 845, width: HALF },
  { path: "failureDate", label: "Failure date", x: R, y: 845, width: HALF },
  { path: "installerName", label: "Certified installer", x: L, y: 925, width: HALF },
  { path: "installerVat", label: "Installer VAT number", x: R, y: 925, width: HALF },
  { path: "parts.0.partNumber", label: "Part number", x: L, y: 1065, width: 300 },
  { path: "parts.0.description", label: "Description", x: 400, y: 1065, width: 560 },
  { path: "parts.0.amount", label: "Amount (EUR excl. VAT)", x: 980, y: 1065, width: 180 },
  { path: "parts.1.partNumber", label: "", x: L, y: 1125, width: 300 },
  { path: "parts.1.description", label: "", x: 400, y: 1125, width: 560 },
  { path: "parts.1.amount", label: "", x: 980, y: 1125, width: 180 },
  { path: "labourHours", label: "Labour hours", x: L, y: 1225, width: 300 },
  { path: "invoiceNumber", label: "Invoice number", x: 400, y: 1225, width: 400 },
  { path: "totalAmount", label: "Total claimed (EUR excl. VAT)", x: 840, y: 1225, width: 320 }
]

/** The rectangle of a cell's input field. */
export const fieldRect = (cell: Cell) => ({ x: cell.x, y: cell.y + 10, width: cell.width, height: 50 })

/** The baseline the value is drawn on. */
export const valueOrigin = (cell: Cell) => ({ x: cell.x + 12, y: cell.y + 10 + 34 })

/** Fits a value into its cell the way the generator draws it. */
export const fitValue = (cell: Cell, value: string) => {
  const max = Math.floor((cell.width - 24) / CHAR_WIDTH)
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

/** The normalised box around the drawn value, with a little padding. */
export const valueBox = (cell: Cell, value: string) => {
  const text = fitValue(cell, value)
  const origin = valueOrigin(cell)
  const px = {
    x: origin.x - 6,
    y: origin.y - VALUE_FONT_SIZE - 2,
    width: text.length * CHAR_WIDTH + 12,
    height: VALUE_FONT_SIZE + 14
  }
  const round = (n: number) => Math.round(n * 10000) / 10000
  return {
    x: round(px.x / PAGE_WIDTH),
    y: round(px.y / PAGE_HEIGHT),
    width: round(px.width / PAGE_WIDTH),
    height: round(px.height / PAGE_HEIGHT)
  }
}
