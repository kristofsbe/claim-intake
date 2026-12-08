/** HTML helpers shared by all templates: escaping, value wrappers, fonts, page CSS. */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/**
 * Wraps a filled-in value so its box can be measured. `fields` are the
 * ground-truth field paths this text is the source of (one element can be
 * the source of two paths, e.g. the installer company on a form is both
 * `submitterCompany` and `installerName`).
 */
export const v = (fields: string | ReadonlyArray<string>, text: string | null, cls = ""): string => {
  if (text === null || text === "") return ""
  const list = typeof fields === "string" ? [fields] : fields
  if (list.length === 0) return `<span class="v${cls ? ` ${cls}` : ""}">${esc(text)}</span>`
  return `<span class="v${cls ? ` ${cls}` : ""}" data-f="${list.join(" ")}">${esc(text)}</span>`
}

const fontsDir = fileURLToPath(new URL("../fonts/", import.meta.url))
let fontCss: string | undefined

const fontFace = (family: string, file: string, extra = "") =>
  `@font-face{font-family:"${family}";src:url(data:font/ttf;base64,${readFileSync(`${fontsDir}${file}`).toString("base64")}) format("truetype");${extra}}`

/** The bundled OFL fonts, embedded as data URLs so rendering needs no network or system fonts. */
export const fonts = (): string => {
  fontCss ??= [
    fontFace("Plex", "IBMPlexSans.ttf", "font-weight:100 700;font-stretch:85% 100%;"),
    fontFace("Lora", "Lora.ttf", "font-weight:400 700;"),
    fontFace("Kalam", "Kalam-Regular.ttf")
  ].join("\n")
  return fontCss
}

export interface PageSize {
  readonly widthMm: number
  readonly heightMm: number
}

/** Replaces ☐/☒ (not in the bundled fonts) by CSS-drawn check boxes. */
export const checkboxes = (text: string): string =>
  text.replace(/☒/g, '<i class="cb on"></i>').replace(/☐/g, '<i class="cb"></i>')

export const A4: PageSize = { widthMm: 210, heightMm: 297 }

export const documentHtml = (opts: {
  readonly body: string
  readonly css: string
  readonly handwritten: boolean
  readonly size?: PageSize
  readonly lang: string
}): string => {
  const size = opts.size ?? A4
  return `<!doctype html>
<html lang="${opts.lang}"><head><meta charset="utf-8"><style>
${fonts()}
@page { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0 }
* { box-sizing: border-box }
html, body { margin: 0; padding: 0 }
body { font-family: "Plex", sans-serif; font-size: 9.5pt; color: #1b1b1b; -webkit-print-color-adjust: exact; print-color-adjust: exact }
.page { width: ${size.widthMm}mm; height: ${size.heightMm}mm; position: relative; overflow: hidden; break-after: page; background: #fff }
.page:last-child { break-after: auto }
.v { white-space: pre-wrap }
.cb { display: inline-block; width: 2.5mm; height: 2.5mm; border: 0.8px solid #555; vertical-align: -0.3mm; margin: 0 0.8mm 0 1.6mm; background: #fff }
.cb.on { background: linear-gradient(45deg, transparent 44%, #333 44% 56%, transparent 56%), linear-gradient(-45deg, transparent 44%, #333 44% 56%, transparent 56%), #fff }
.hw .v { font-family: "Kalam", cursive; color: #1d3a8f; font-size: 1.18em; line-height: 1.15 }
${opts.css}
</style></head>
<body class="${opts.handwritten ? "hw" : "typed"}">${opts.body}</body></html>`
}

/** A blue-ink signature scribble. */
export const signatureSvg = (seed: number): string => {
  const a = 8 + (seed % 7)
  const b = 14 + (seed % 5)
  return `<svg class="sig" width="150" height="46" viewBox="0 0 150 46"><path d="M6 32 C 18 ${a}, 26 ${a + 30}, 36 20 S 52 ${b}, 60 30 S 78 ${a + 4}, 88 26 S 104 40, 116 ${b} S 132 30, 144 22" fill="none" stroke="#1d3a8f" stroke-width="1.8" stroke-linecap="round"/><path d="M30 38 L 120 35" stroke="#1d3a8f" stroke-width="1.2" fill="none"/></svg>`
}

export const logos = {
  noordwind: `<svg width="50" height="50" viewBox="0 0 50 50"><circle cx="25" cy="25" r="24" fill="#0b6e75"/><path d="M10 18 H28 a6 6 0 1 0 -6 -6" stroke="#fff" stroke-width="3.2" fill="none" stroke-linecap="round"/><path d="M10 26 H36 a6 6 0 1 1 -6 6" stroke="#fff" stroke-width="3.2" fill="none" stroke-linecap="round"/><path d="M10 34 H22" stroke="#9fe0dc" stroke-width="3.2" stroke-linecap="round"/></svg>`,
  ardenne: `<svg width="46" height="52" viewBox="0 0 46 52"><rect x="1" y="1" width="44" height="50" rx="4" fill="#7d1a12"/><path d="M23 8 C 30 18, 36 24, 34 34 C 33 42, 27 46, 23 46 C 17 46, 11 41, 12 33 C 13 26, 18 24, 19 17 C 22 21, 22 25, 25 27 C 27 22, 25 15, 23 8 Z" fill="#f29a2e"/><path d="M23 30 C 26 34, 28 37, 27 41 C 26 43, 24 44, 23 44 C 20 44, 18 42, 19 39 C 20 36, 22 35, 23 30 Z" fill="#ffd88a"/></svg>`,
  calora: `<svg width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#2f6b3a"/><path d="M10 25 L24 12 L38 25" stroke="#fff" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round"/><path d="M15 23 V37 H33 V23" stroke="#fff" stroke-width="3" fill="none" stroke-linejoin="round"/><path d="M24 35 C 19 31, 20 26, 24 22 C 28 26, 29 31, 24 35 Z" fill="#f2b33d"/></svg>`,
  polderlucht: `<svg width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" rx="6" fill="#2b5c8a"/><path d="M6 14 Q 13 8, 20 14 T 34 14 M6 22 Q 13 16, 20 22 T 34 22 M6 30 Q 13 24, 20 30 T 34 30" stroke="#fff" stroke-width="2.4" fill="none"/></svg>`
}
