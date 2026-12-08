/**
 * Writes a tiny PDF with a real text layer (Helvetica, WinAnsi encoding), so
 * tests don't need committed PDF fixtures or a PDF library.
 */

export interface PdfText {
  /** Left edge in points from the left of the page. */
  readonly x: number
  /** Baseline in points from the top of the page. */
  readonly y: number
  readonly size: number
  readonly text: string
}

export interface PdfPage {
  readonly width?: number
  readonly height?: number
  readonly texts: ReadonlyArray<PdfText>
}

const winAnsi: Record<string, number> = { "€": 0x80, "—": 0x97, "–": 0x96 }

const escapeText = (s: string) =>
  Array.from(s)
    .map((ch) => {
      const code = winAnsi[ch] ?? ch.charCodeAt(0)
      if (ch === "(" || ch === ")" || ch === "\\") return `\\${ch}`
      if (code < 0x20 || code > 0x7e) return `\\${code.toString(8).padStart(3, "0")}`
      return ch
    })
    .join("")

export const minimalPdf = (pages: ReadonlyArray<PdfPage>): Uint8Array => {
  const objects: Array<string> = []
  const fontId = 3
  const pageIds = pages.map((_, i) => 4 + i * 2)
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>"
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`
  objects[fontId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
  pages.forEach((page, i) => {
    const w = page.width ?? 595
    const h = page.height ?? 842
    const id = pageIds[i]!
    const content = page.texts
      .map((t) => `BT /F1 ${t.size} Tf ${t.x.toFixed(2)} ${(h - t.y).toFixed(2)} Td (${escapeText(t.text)}) Tj ET`)
      .join("\n")
    objects[id] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${id + 1} 0 R ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> >> >>`
    objects[id + 1] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`
  })

  let out = "%PDF-1.4\n"
  const offsets: Array<number> = []
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, "latin1")
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`
  }
  const xrefAt = Buffer.byteLength(out, "latin1")
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, "latin1"))
}
