/**
 * The document page viewer shared by the claim review screen and the
 * ground-truth screen: a toolbar (pager, zoom), and the page image with boxes
 * overlaid in normalised page coordinates. Stateless: the caller keeps page,
 * zoom, hover and focus in its Model and passes the messages to send.
 */
import { type BBox, BBox as BBoxSchema } from "@claim-intake/domain"
import { Effect, Schema, Stream } from "effect"
import { Component, Mount, type View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"

export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 3
export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 4) / 4))

/** Zoom so a box of this width fills about 40% of the viewer, but never zoom out. */
export const zoomFor = (current: number, box: BBox | null) =>
  box === null ? current : Math.max(current, clampZoom(Math.min(2, 0.4 / box.width)))

/**
 * Scrolls the viewer so `box` is centred, each time `seq` changes. Runs after
 * the commit, so a new zoom has already been laid out when it measures.
 */
export const ScrollToBox = Mount.make(
  "ScrollToBox",
  { args: { box: Schema.NullOr(BBoxSchema), seq: Schema.Number } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ box, seq }) =>
      Effect.sync(() => {
        const frame = node.firstElementChild
        if (seq === 0 || box === null || !(frame instanceof HTMLElement)) return
        // The frame's position in the scroll content: its on-screen offset from
        // the scroll container's padding box, plus how far that is scrolled.
        const f = frame.getBoundingClientRect()
        const v = node.getBoundingClientRect()
        const left = f.left - v.left - node.clientLeft + node.scrollLeft
        const top = f.top - v.top - node.clientTop + node.scrollTop
        const cx = left + (box.x + box.width / 2) * f.width
        const cy = top + (box.y + box.height / 2) * f.height
        node.scrollTo({ left: cx - node.clientWidth / 2, top: cy - node.clientHeight / 2, behavior: "smooth" })
      })
    ).pipe(Effect.as(Component.noop))
)

/** Scrolls the field row for `path` (any `[data-path]` inside the node) into view, each time `seq` changes. */
export const RevealField = Mount.make(
  "RevealField",
  { args: { path: Schema.NullOr(Schema.String), seq: Schema.Number } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ path, seq }) =>
      Effect.sync(() => {
        if (seq === 0 || path === null) return
        node.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })
      })
    ).pipe(Effect.as(Component.noop))
)

/** One overlay box. Interactive boxes are buttons; the others are drawn under them and ignore the pointer. */
export interface ViewerBox {
  readonly key: string
  readonly path: string
  readonly box: BBox
  readonly classes: ReadonlyArray<string | false | null | undefined>
  /** Text drawn on the box's edge, such as the field name. */
  readonly label?: string | undefined
  readonly title?: string | undefined
  readonly interactive: boolean
}

export interface PageViewerOptions<M> {
  readonly src: string | null
  readonly alt: string
  /** The page's pixel size; null while the pages are being prepared. */
  readonly size: { readonly width: number; readonly height: number } | null
  readonly page: number
  readonly pageCount: number
  readonly zoom: number
  readonly boxes: ReadonlyArray<ViewerBox>
  readonly scrollTo: { readonly box: BBox | null; readonly seq: number }
  readonly onZoom: (zoom: number) => M
  readonly onPage: (page: number) => M
  readonly onHover: (path: string | null) => M
  readonly onClickBox: (path: string) => M
  /** Extra toolbar content, between the pager and the zoom. */
  readonly toolbar?: View.Input<M> | undefined
}

const position = (box: BBox) => ({
  left: `${box.x * 100}%`,
  top: `${box.y * 100}%`,
  width: `${box.width * 100}%`,
  height: `${box.height * 100}%`
})

export const PageViewer = <M>(h: Html.H<M>, o: PageViewerOptions<M>) => {
  const zoomButton = (icon: "minus" | "plus", zoom: number, aria: string) =>
    h.button
      .class("icon-button")
      .attrs({ type: "button", "aria-label": aria, title: aria })
      .disabled(zoom === o.zoom || zoom < MIN_ZOOM || zoom > MAX_ZOOM)
      .on("click", o.onZoom(clampZoom(zoom)))
      .children(Icon(h, icon))
  const passive = o.boxes.filter((b) => !b.interactive)
  const active = o.boxes.filter((b) => b.interactive)

  return h.div.class("viewer").children(
    h.div.class("viewer-toolbar").children(
      h.div.class("pager").children(
        o.pageCount > 1 &&
          h.button
            .class("icon-button")
            .attrs({ type: "button", "aria-label": "Previous page" })
            .disabled(o.page <= 1)
            .on("click", o.onPage(o.page - 1))
            .children(Icon(h, "chevronLeft")),
        h.span
          .class("muted")
          .attr("aria-live", "polite")
          .children(o.pageCount === 0 ? "Preparing pages…" : `Page ${o.page} of ${o.pageCount}`),
        o.pageCount > 1 &&
          h.button
            .class("icon-button")
            .attrs({ type: "button", "aria-label": "Next page" })
            .disabled(o.page >= o.pageCount)
            .on("click", o.onPage(o.page + 1))
            .children(Icon(h, "chevronRight"))
      ),
      o.toolbar ?? null,
      h.div.class("zoom").children(
        zoomButton("minus", o.zoom - 0.25, "Zoom out"),
        h.span
          .class("zoom-level")
          .attr("aria-live", "polite")
          .children(`${Math.round(o.zoom * 100)}%`),
        zoomButton("plus", o.zoom + 0.25, "Zoom in"),
        h.button
          .class("text-button")
          .attr("type", "button")
          .disabled(o.zoom === 1)
          .on("click", o.onZoom(1))
          .children("Fit")
      )
    ),
    h.div
      .class("viewer-scroll")
      .attr("data-testid", "viewer")
      .onMount(ScrollToBox({ box: o.scrollTo.box, seq: o.scrollTo.seq }))
      .children(
        o.size === null || o.src === null
          ? h.div.class("page-placeholder").children(h.span.class("spinner"), "The pages appear when they're prepared.")
          : h.div
              .class("page-frame")
              .style({ width: `${o.zoom * 100}%`, aspectRatio: `${o.size.width} / ${o.size.height}` })
              .children(
                h.img.attrs({ src: o.src, alt: o.alt, draggable: "false" }),
                passive.map((b) =>
                  h.div
                    .key(b.key)
                    .class("box", "box-passive", ...b.classes)
                    .attrs({ "data-path": b.path, "aria-hidden": "true", title: b.title })
                    .style(position(b.box))
                    .children(b.label !== undefined && h.span.class("box-label").children(b.label))
                ),
                active.map((b) =>
                  h.button
                    .key(b.key)
                    .class("box", ...b.classes)
                    .attrs({ type: "button", "data-path": b.path, "aria-label": `Show ${b.title ?? b.path}` })
                    .style(position(b.box))
                    .on("pointerenter", o.onHover(b.path))
                    .on("pointerleave", o.onHover(null))
                    .on("click", o.onClickBox(b.path))
                    .children(b.label !== undefined && h.span.class("box-label").children(b.label))
                )
              )
      )
  )
}
