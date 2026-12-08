import type { Html } from "effect/ui/html"

/**
 * A small line-icon set (24×24, 1.75 stroke, `currentColor`), drawn as inline
 * SVG so icons follow the text colour in both themes. Decorative: hidden from
 * assistive tech; the surrounding text carries the meaning.
 */
const paths = {
  play: ["M7 4.5v15l12-7.5z"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  x: ["M6 6l12 12", "M18 6L6 18"],
  alert: ["M12 3.5l9.5 16.5h-19z", "M12 10v4.5", "M12 17.6v.1"],
  info: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 11v5.5", "M12 7.6v.1"],
  upload: ["M12 15.5V4", "M7.5 8.5L12 4l4.5 4.5", "M4.5 15v3.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V15"],
  file: ["M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z", "M14 3.5V8h4.5"],
  image: [
    "M5 4.5h14A1.5 1.5 0 0 1 20.5 6v12a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5z",
    "M3.5 16l4.5-4.5 4 4 3-3 5.5 5.5",
    "M15.5 9.5v.1"
  ],
  inbox: ["M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5", "M5.5 5h13l2 8.5V19H3.5v-5.5z"],
  cog: [
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.4-2.3 1a7.4 7.4 0 0 0-2.6-1.5L14 2.6h-4l-.5 2.5A7.4 7.4 0 0 0 6.9 6.6l-2.3-1-2 3.4 2 1.5a7.6 7.6 0 0 0 0 3l-2 1.5 2 3.4 2.3-1a7.4 7.4 0 0 0 2.6 1.5l.5 2.5h4l.5-2.5a7.4 7.4 0 0 0 2.6-1.5l2.3 1 2-3.4z"
  ],
  sparkle: ["M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8z", "M18.5 16v4", "M16.5 18h4"],
  rules: ["M9 6.5h11", "M9 12h11", "M9 17.5h11", "M4 6.5l1 1 2-2", "M4 12l1 1 2-2", "M4 17.5l1 1 2-2"],
  decision: ["M12 3l9 9-9 9-9-9z", "M9 12l2 2 4-4"],
  hourglass: [
    "M6.5 3.5h11",
    "M6.5 20.5h11",
    "M7.5 3.5c0 5 9 6 9 8.5s-9 3.5-9 8.5",
    "M16.5 3.5c0 5-9 6-9 8.5s9 3.5 9 8.5"
  ],
  bell: ["M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z", "M10 20.5a2 2 0 0 0 4 0"],
  escalate: ["M12 20V5", "M6.5 10.5L12 5l5.5 5.5", "M5 3.5h14"],
  snooze: ["M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7.5V12l3 2"],
  user: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4.5 20.5a7.5 7.5 0 0 1 15 0"],
  pencil: ["M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5z", "M13.5 7l3 3"],
  briefcase: [
    "M4.5 7.5h15a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z",
    "M9 7.5V5.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2",
    "M3.5 13h17"
  ],
  mail: ["M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z", "M4 6.5l8 6.5 8-6.5"],
  archive: ["M3.5 4.5h17v4h-17z", "M5 8.5V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8.5", "M10 12.5h4"],
  error: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M9 9l6 6", "M15 9l-6 6"],
  refresh: ["M19.5 12a7.5 7.5 0 1 1-2.2-5.3", "M19.5 4v4.5H15"],
  external: ["M14 4.5h5.5V10", "M19.5 4.5L11 13", "M17 14v4.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1h4.5"],
  chevronLeft: ["M14.5 6L8.5 12l6 6"],
  chevronRight: ["M9.5 6l6 6-6 6"],
  arrowRight: ["M5 12h14", "M13.5 6.5L19 12l-5.5 5.5"],
  shield: ["M12 3.5l7 3v5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9v-5z", "M9 12l2 2 4-4"],
  copy: ["M9 9h10.5v11.5H9z", "M15 9V3.5H4.5V15H9"],
  chart: ["M4 20h16", "M7 16.5v-5", "M12 16.5V7", "M17 16.5v-8"],
  minus: ["M5 12h14"],
  plus: ["M12 5v14", "M5 12h14"]
} as const

export type IconName = keyof typeof paths

export const Icon = <M>(h: Html.H<M>, name: IconName) =>
  h.svg
    .class("icon", `icon-${name}`)
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.75",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(paths[name].map((d) => h.path.attr("d", d)))
