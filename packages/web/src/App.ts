import { demoUsers, UserId } from "@claim-intake/domain"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { ToggleGroup } from "effect/ui/kit"
import { ClaimsClient } from "./ClaimsClient.ts"
import { PlayDemo } from "./claims/ClaimCommands.ts"
import { ListClaims } from "./claims/ListClaims.ts"
import { roleLabel } from "./components/format.ts"
import { Icon } from "./components/Icon.ts"
import { Preferences, PreferencesMessage, StoredPreferences, Theme } from "./components/Preferences.ts"
import { ListGroundTruth } from "./groundTruth/ListGroundTruth.ts"
import { ClaimsIndex } from "./pages/ClaimsIndex.ts"
import { ClaimPage } from "./pages/claims/ClaimPage.ts"
import { EvalsPage } from "./pages/EvalsPage.ts"
import { GroundTruthIndex } from "./pages/groundTruth/GroundTruthIndex.ts"
import { GroundTruthPage } from "./pages/groundTruth/GroundTruthPage.ts"
import { UploadPage } from "./pages/UploadPage.ts"
import { AppRoute } from "./routes.ts"
import { GetHealth } from "./system/GetHealth.ts"

const AppNavigation = Router.navigable(AppRoute)

const Toast = Schema.NullOr(
  Schema.Struct({ seq: Schema.Number, tone: Schema.Literals(["ok", "bad"]), text: Schema.String })
)

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedBackToClaims: {},
  SelectedUser: { user: UserId },
  SelectedTheme: { theme: Theme },
  ClickedPlayDemo: {},
  SucceededPlayDemo: { queued: Schema.Number },
  FailedPlayDemo: { text: Schema.String },
  ExpiredToast: { seq: Schema.Number },
  ClickedDismissToast: {}
})

/** Hides the toast after a few seconds, unless a newer one replaced it. */
const ExpireToast = Command.make("app/ExpireToast", { args: { seq: Schema.Number }, mode: "switch" }, ({ seq }) =>
  Effect.sleep("6 seconds").pipe(Effect.as(AppMessage.ExpiredToast({ seq })))
)

const themes: ReadonlyArray<{ readonly theme: Theme; readonly label: string; readonly text: string }> = [
  { theme: "light", label: "Light theme", text: "Light" },
  { theme: "system", label: "Follow the system theme", text: "Auto" },
  { theme: "dark", label: "Dark theme", text: "Dark" }
]

const navItems = [
  { tag: "Claims", label: "Claims", href: AppRoute.Claims.href() },
  { tag: "Upload", label: "Upload", href: AppRoute.Upload.href() },
  { tag: "Evals", label: "Evaluation", href: AppRoute.Evals.href() },
  { tag: "GroundTruth", label: "Ground truth", href: AppRoute.GroundTruth.href() }
] as const

/** How the server answers model calls (`LLM_MODE`), shown so nobody mistakes fake output for a model's. */
const llmModes: Record<string, { readonly text: string; readonly title: string }> = {
  live: { text: "live LLM", title: "Model calls go to the providers" },
  replay: { text: "replay", title: "Model calls are answered from recorded outputs" },
  record: { text: "record", title: "Model calls go to the providers and are recorded" },
  fake: {
    text: "fake LLM · synthetic outputs",
    title: "No model is called: outputs are generated from the ground truth"
  }
}

const isActive = (route: AppRoute, tag: (typeof navItems)[number]["tag"]) =>
  route._tag === tag ||
  (tag === "Claims" && route._tag === "Claim") ||
  (tag === "GroundTruth" && route._tag === "GroundTruthDocument")

const AppNoProviders = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute, preferences: StoredPreferences }),
  model: Schema.Struct({ route: AppRoute, toast: Toast }),
  message: AppMessage,
  reads: { preferences: Preferences },
  queries: {
    health: { query: GetHealth, args: () => ({}) },
    // The ground-truth screen is listed only once there are eval results to compare.
    groundTruth: { query: ListGroundTruth, args: () => ({}) }
  },
  restore: (model) => ({ ...model, toast: null })
}).make({
  init: ($) => ({ route: $.props.route, toast: null }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    ClickedBackToClaims: ($) => $.run(AppNavigation.Claims.push().pipe(Command.asNoop)),
    SelectedUser: ($, { user }) => $.send(Preferences, PreferencesMessage.SelectedUser({ user })),
    SelectedTheme: ($, { theme }) => $.send(Preferences, PreferencesMessage.SelectedTheme({ theme })),
    ClickedPlayDemo: ($) =>
      $.run(
        PlayDemo.make().pipe(
          Command.match({
            onSuccess: ({ queued }) => AppMessage.SucceededPlayDemo({ queued }),
            onFailure: (error) =>
              AppMessage.FailedPlayDemo({
                text: error._tag === "ActionNotAllowed" ? error.message : "The demo couldn't be started."
              })
          })
        )
      ),
    SucceededPlayDemo: ($, { queued }) => {
      const seq = ($.model.toast?.seq ?? 0) + 1
      return $.evolve({
        toast: {
          seq,
          tone: "ok",
          text:
            queued === 0
              ? "Nothing to play: no demo documents found."
              : `Demo started: ${queued} document${queued === 1 ? "" : "s"} arriving over the next few seconds.`
        }
      })
        .run(AppNavigation.Claims.push().pipe(Command.asNoop))
        .run(ExpireToast.make({ seq }))
    },
    FailedPlayDemo: ($, { text }) => {
      const seq = ($.model.toast?.seq ?? 0) + 1
      return $.evolve({ toast: { seq, tone: "bad", text } }).run(ExpireToast.make({ seq }))
    },
    ExpiredToast: ($, { seq }) => ($.model.toast?.seq === seq ? $.evolve({ toast: null }) : $.model),
    ClickedDismissToast: ($) => $.evolve({ toast: null })
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [Head.titleTemplate((title) => `${title} · Calora claims`), HtmlHead.lang("en")],
  view: (h, { route, toast }) => {
    const { theme, user } = h.reads.preferences
    const health = h.queries.health
    const demoMode = AsyncResult.isSuccess(health) && health.value.demoMode
    const llmMode = AsyncResult.isSuccess(health) ? health.value.llmMode : null
    const mode = llmMode === null ? null : (llmModes[llmMode] ?? { text: llmMode, title: "LLM mode" })
    const groundTruth = h.queries.groundTruth
    const hasEvalResults = AsyncResult.isSuccess(groundTruth) && groundTruth.value.sources.length > 0
    const nav = navItems.filter((item) => item.tag !== "GroundTruth" || hasEvalResults || route._tag === item.tag)
    const current = demoUsers.find((u) => u.id === user)
    return h.div
      .class("app")
      .attr("data-theme", theme)
      .children(
        h.a.class("skip-link").attr("href", "#main").children("Skip to content"),
        h.header.class("topbar").children(
          h.a
            .class("brand")
            .attrs({ href: AppRoute.Claims.href(), "aria-label": "Calora claim intake, home" })
            .children(
              h.span.class("brand-mark").attr("aria-hidden", "true").children("C"),
              h.span.class("brand-name").children("Calora"),
              h.span.class("brand-product").children("Claim intake")
            ),
          h.nav
            .class("nav")
            .attr("aria-label", "Main")
            .children(
              nav.map((item) =>
                h.a
                  .key(item.tag)
                  .class("nav-link", isActive(route, item.tag) && "is-active")
                  .attrs({ href: item.href, "aria-current": isActive(route, item.tag) ? "page" : undefined })
                  .children(item.label)
              )
            ),
          h.div.class("topbar-right").children(
            mode !== null &&
              h.span
                .class("chip", llmMode === "fake" ? "chip-warn" : "chip-muted", "llm-mode")
                .attrs({ title: mode.title, "data-testid": "llm-mode" })
                .children(mode.text),
            demoMode &&
              h.button
                .class("button", "button-demo")
                .attrs({ type: "button", title: "Send the demo documents through the workflow" })
                .disabled(h.isRunning(PlayDemo))
                .on("click", AppMessage.ClickedPlayDemo())
                .children(Icon(h, "play"), h.isRunning(PlayDemo) ? "Starting…" : "Play demo"),
            // Kit ToggleGroup: roving tab stop and arrow keys; the value stays ours.
            ToggleGroup(h, {
              props: { value: [theme], items: themes.map((t) => ({ value: t.theme })) },
              onEmit: ({ value }) => {
                const next = value.find((v) => v !== theme)
                return Schema.is(Theme)(next) ? AppMessage.SelectedTheme({ theme: next }) : undefined
              },
              view: (group) =>
                group.root(h.div.class("segmented").attrs({ role: "group", "aria-label": "Theme" })).children(
                  themes.map((t) =>
                    group.item({
                      element: h.button
                        .class("segment")
                        .attrs({ "aria-label": t.label, title: t.label })
                        .children(t.text),
                      value: t.theme
                    })
                  )
                )
            }),
            h.label.class("user-switch").children(
              h.span
                .class("avatar", `avatar-${user}`)
                .attr("aria-hidden", "true")
                .children((current?.name ?? user).slice(0, 1).toUpperCase()),
              h.span.class("visually-hidden").children("Acting as"),
              h.select
                .attrs({ "aria-label": "Acting as", "data-testid": "user-switch" })
                .value(user)
                .on("change", ({ value }) =>
                  AppMessage.SelectedUser({ user: Schema.is(UserId)(value) ? value : "hanne" })
                )
                .children(
                  demoUsers.map((u) =>
                    h.option
                      .key(u.id)
                      .attr("value", u.id)
                      .children(`${u.name} · ${roleLabel(u.role)}`)
                  )
                )
            )
          )
        ),
        toast !== null &&
          h.div
            .class("toast", `toast-${toast.tone}`)
            .attr("role", toast.tone === "bad" ? "alert" : "status")
            .children(
              Icon(h, toast.tone === "ok" ? "check" : "alert"),
              h.span(toast.text),
              h.button
                .class("icon-button", "icon-button-ghost")
                .attrs({ type: "button", "aria-label": "Dismiss" })
                .on("click", AppMessage.ClickedDismissToast())
                .children(Icon(h, "x"))
            ),
        h.main
          .class("main")
          .attrs({ id: "main", tabindex: "-1" })
          .children(
            AppRoute.match(route, {
              Claims: (route) => ClaimsIndex(h, { key: AppRoute.printPath(route), props: { route } }),
              Upload: () => UploadPage(h, { key: "upload", props: {} }),
              Evals: (route) => EvalsPage(h, { key: "evals", props: { route } }),
              Claim: (route) => ClaimPage(h, { key: AppRoute.printPath(route), props: { id: route.params.id } }),
              GroundTruth: (route) => GroundTruthIndex(h, { key: "ground-truth", props: { route } }),
              GroundTruthDocument: (route) => GroundTruthPage(h, { key: AppRoute.printPath(route), props: { route } }),
              NotFound: () =>
                h.section
                  .class("page", "not-found")
                  .children(
                    h.div
                      .class("card", "empty")
                      .children(
                        h.h1("Page not found"),
                        h.p.class("muted").children("There is nothing at this address."),
                        h.button
                          .class("button", "button-primary")
                          .on("click", AppMessage.ClickedBackToClaims())
                          .children("Back to all claims")
                      )
                  )
            })
          )
      )
  }
})

/** The root, hosting the app-wide `Preferences` provider and the shell's queries. */
export const App = AppNoProviders.pipe(
  Component.provide([
    {
      provider: Preferences,
      props: (props: { readonly preferences: StoredPreferences }) => ({ initial: props.preferences })
    },
    Layer.mergeAll(GetHealth.layer, ListGroundTruth.layer, PlayDemo.layer, ListClaims.layer).pipe(
      Layer.provide(ClaimsClient.layer)
    )
  ])
)
