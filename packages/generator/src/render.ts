/**
 * Renders template HTML to PDF with Playwright Chromium and measures where
 * every filled-in value landed, in normalised page coordinates.
 */
import { execFileSync } from "node:child_process"
import type { Browser } from "playwright"
import { chromium } from "playwright"

export interface MeasuredBox {
  readonly fields: ReadonlyArray<string>
  /** 1-based page. */
  readonly page: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface RenderResult {
  readonly pages: number
  readonly boxes: ReadonlyArray<MeasuredBox>
}

// Runs in the page. Kept as a string so the package needs no DOM typings.
// Boxes are tightened to the glyph ink (canvas text metrics) so they line up
// with OCR word boxes rather than with the taller CSS line boxes.
const MEASURE = `(() => {
  const pages = Array.from(document.querySelectorAll(".page"));
  const ctx = document.createElement("canvas").getContext("2d");
  const ink = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
    const outer = el.getBoundingClientRect();
    if (rects.length === 0) return { left: outer.left, top: outer.top, right: outer.right, bottom: outer.bottom, fallback: true };
    const cs = getComputedStyle(el);
    ctx.font = cs.font;
    ctx.letterSpacing = cs.letterSpacing === "normal" ? "0px" : cs.letterSpacing;
    ctx.fontVariantCaps = cs.fontVariantCaps;
    const lines = el.innerText.split("\\n").map((l) => l.trim()).filter(Boolean);
    const m = ctx.measureText(lines.join(" "));
    const asc = m.fontBoundingBoxAscent;
    const lineHeight = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    const first = rects[0];
    const last = rects[rects.length - 1];
    // Only trust the metrics when the layout used the same font box.
    const consistent = rects.every((r) => Math.abs(r.height - lineHeight) < 1.5);
    const top = consistent ? first.top + asc - m.actualBoundingBoxAscent : Math.min(...rects.map((r) => r.top));
    const bottom = consistent ? last.top + asc + m.actualBoundingBoxDescent : Math.max(...rects.map((r) => r.bottom));
    let left = Math.min(...rects.map((r) => r.left));
    let right = Math.max(...rects.map((r) => r.right));
    if (rects.length === 1 && lines.length === 1 && consistent) {
      left = first.left - m.actualBoundingBoxLeft;
      right = Math.min(first.right, first.left + m.actualBoundingBoxRight);
    }
    return { left: left - 0.5, top: top - 0.5, right: right + 0.5, bottom: bottom + 0.5, fallback: !consistent };
  };
  const boxes = Array.from(document.querySelectorAll("[data-f]")).map((el) => {
    const page = el.closest(".page");
    const pr = page.getBoundingClientRect();
    const rects = el.getClientRects();
    const r = el.getBoundingClientRect();
    const sparse = rects.length > 1 && rects[0].left > r.left + 2;
    const b = ink(el);
    return {
      sparse,
      fallback: b.fallback,
      fields: el.getAttribute("data-f").split(" ").filter(Boolean),
      page: pages.indexOf(page) + 1,
      x: (b.left - pr.left) / pr.width,
      y: (b.top - pr.top) / pr.height,
      width: (b.right - b.left) / pr.width,
      height: (b.bottom - b.top) / pr.height
    };
  });
  const overflow = pages.some((p) => p.scrollHeight > p.clientHeight + 1);
  return { pages: pages.length, boxes, overflow };
})()`

export const withBrowser = async <A>(f: (browser: Browser) => Promise<A>): Promise<A> => {
  const browser = await chromium.launch()
  try {
    return await f(browser)
  } finally {
    await browser.close()
  }
}

export const pdfPageCount = (pdfPath: string): number => {
  const info = execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" })
  const m = /^Pages:\s+(\d+)/m.exec(info)
  if (!m) throw new Error(`pdfinfo: no page count for ${pdfPath}`)
  return Number(m[1])
}

const BUNDLED_FONTS = ["IBMPlexSans", "Lora", "Kalam"]

/** Fails when Chromium fell back to a system font (a glyph missing from the bundled fonts). */
export const assertBundledFonts = (pdfPath: string): void => {
  const lines = execFileSync("pdffonts", [pdfPath], { encoding: "utf8" }).split("\n").slice(2).filter(Boolean)
  for (const line of lines) {
    const name = (line.split(/\s+/)[0] ?? "").replace(/^[A-Z]{6}\+/, "")
    if (!BUNDLED_FONTS.some((f) => name.startsWith(f))) throw new Error(`${pdfPath}: uses non-bundled font ${name}`)
  }
}

export const renderPdf = async (browser: Browser, html: string, pdfPath: string): Promise<RenderResult> => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } })
  try {
    await page.emulateMedia({ media: "print" })
    await page.setContent(html, { waitUntil: "load" })
    await page.evaluate("document.fonts.ready.then(() => true)")
    const measured = (await page.evaluate(MEASURE)) as RenderResult & { overflow: boolean }
    if (measured.overflow) throw new Error(`content overflows a page (${pdfPath})`)
    for (const b of measured.boxes as ReadonlyArray<MeasuredBox & { sparse: boolean; fallback: boolean }>) {
      // A value wrapped mid-line: its bounding box would mostly cover other text.
      if (b.sparse) throw new Error(`${pdfPath}: box for ${b.fields.join(",")} wraps mid-line`)
      if (b.fallback)
        console.warn(`${pdfPath}: ${b.fields.join(",")} measured from the line box (font metrics mismatch)`)
    }
    await page.pdf({ path: pdfPath, preferCSSPageSize: true, printBackground: true })
    assertBundledFonts(pdfPath)
    const pdfPages = pdfPageCount(pdfPath)
    if (pdfPages !== measured.pages) {
      throw new Error(`${pdfPath}: PDF has ${pdfPages} pages but the HTML has ${measured.pages}`)
    }
    return {
      pages: measured.pages,
      boxes: measured.boxes.map(({ fields, page: p, x, y, width, height }) => ({
        fields,
        page: p,
        x,
        y,
        width,
        height
      }))
    }
  } finally {
    await page.close()
  }
}
