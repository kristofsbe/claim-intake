import { demoUsers, UserId } from "@claim-intake/domain"
import { Schema } from "effect"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { ToggleGroup } from "effect/ui/kit"
import { roleLabel } from "./components/format.ts"
import { Preferences, PreferencesMessage, Theme } from "./components/Preferences.ts"
import { ClaimsIndex } from "./pages/ClaimsIndex.ts"
import { ClaimPage } from "./pages/claims/ClaimPage.ts"
import { AppRoute } from "./routes.ts"

const AppNavigation = Router.navigable(AppRoute)

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedBackToClaims: {},
  SelectedUser: { user: UserId },
  SelectedTheme: { theme: Theme }
})

const themes: ReadonlyArray<{ readonly theme: Theme; readonly label: string; readonly text: string }> = [
  { theme: "light", label: "Light theme", text: "Light" },
  { theme: "system", label: "Follow the system theme", text: "Auto" },
  { theme: "dark", label: "Dark theme", text: "Dark" }
]

const AppNoProviders = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
  reads: { preferences: Preferences }
}).make({
  init: ($) => ({ route: $.props.route }),
  update: {
    ChangedRoute: ($, { route }) => $.set({ route }),
    ClickedBackToClaims: ($) => $.run(AppNavigation.Claims.push().pipe(Command.asNoop)),
    SelectedUser: ($, { user }) => $.send(Preferences, PreferencesMessage.SelectedUser({ user })),
    SelectedTheme: ($, { theme }) => $.send(Preferences, PreferencesMessage.SelectedTheme({ theme }))
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [Head.titleTemplate((title) => `${title} · Calora claims`), HtmlHead.lang("en")],
  view: (h, { route }) => {
    const { theme, user } = h.reads.preferences
    return h.div
      .class("app")
      .attr("data-theme", theme)
      .children(
        h.header.class("topbar").children(
          h.a
            .class("brand")
            .attr("href", AppRoute.Claims.href())
            .children(
              h.span.class("brand-mark").children("C"),
              h.span.class("brand-name").children("Calora"),
              h.span.class("brand-product").children("Claim intake")
            ),
          h.nav
            .class("nav")
            .attr("aria-label", "Main")
            .children(
              h.a
                .class("nav-link", route._tag !== "NotFound" && "is-active")
                .attr("href", AppRoute.Claims.href())
                .children("Claims")
            ),
          h.div.class("topbar-right").children(
            // Kit ToggleGroup: roving tab stop and arrow keys; the value stays ours.
            ToggleGroup(h, {
              props: { value: [theme], items: themes.map((t) => ({ value: t.theme })) },
              onEmit: ({ value }) => {
                const next = value.find((v) => v !== theme)
                return Schema.is(Theme)(next) ? AppMessage.SelectedTheme({ theme: next }) : undefined
              },
              view: (group) =>
                group.root(h.div.class("segmented").attr("aria-label", "Theme")).children(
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
              h.span.class("avatar").children(user.slice(0, 1).toUpperCase()),
              h.select
                .attr("aria-label", "Acting as")
                .value(user)
                .on("change", ({ value }) =>
                  AppMessage.SelectedUser({ user: Schema.is(UserId)(value) ? value : "hanne" })
                )
                .children(
                  demoUsers.map((u) => h.option.attr("value", u.id).children(`${u.name} (${roleLabel(u.role)})`))
                )
            )
          )
        ),
        h.main.class("main").children(
          AppRoute.match(route, {
            Claims: (route) => ClaimsIndex(h, { key: AppRoute.printPath(route), props: { route } }),
            Claim: (route) => ClaimPage(h, { key: AppRoute.printPath(route), props: { id: route.params.id } }),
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

/** The root, hosting the app-wide `Preferences` provider. */
export const App = AppNoProviders.pipe(Component.provide([Preferences]))
