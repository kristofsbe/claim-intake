import { renderPage } from "../helpers/render.ts"

renderPage(
  "/tmp/ocrexp/r90.png",
  [
    { text: "Naam: Sofie Janssens", x: 150, y: 320, key: "a" },
    { text: "Serienummer: AR-2022-118734", x: 150, y: 400 }
  ],
  { post: ["-rotate", "90"] }
)
