import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { App } from "./App.ts"
import { readStoredPreferences } from "./components/Preferences.ts"
import { AppRoute } from "./routes.ts"

// The entry provides platform Layers only: the Router and the HTTP client.
// Pages provide their own queries and Commands. The stored preferences (user,
// theme) are read once here and seed the app-wide provider.
const preferences = readStoredPreferences()

const Main = Layer.suspend(() =>
  BrowserHost.mount(
    App,
    Effect.map(Router.props(AppRoute), ({ route }) => ({ route, preferences })),
    document.getElementById("app")!
  )
).pipe(Layer.provide([BrowserRouter.layer({ routes: AppRoute }), FetchHttpClient.layer]))

Layer.launch(Main).pipe(Effect.runFork)
