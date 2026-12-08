import { UserId } from "@claim-intake/domain"
import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"

export const Theme = Schema.Literals(["system", "light", "dark"])
export type Theme = typeof Theme.Type

export const PreferencesMessage = UiSchema.TaggedEnum({
  SelectedUser: { user: UserId },
  SelectedTheme: { theme: Theme }
})

/**
 * App-wide state: who is acting (the demo has no login, just a switcher) and
 * the colour theme. Hosted on the root with `Component.provide`; readers use
 * `reads: { preferences: Preferences }` and `$.send(Preferences, …)`.
 */
export const Preferences = Component.define({
  name: "Preferences",
  model: Schema.Struct({ user: UserId, theme: Theme }),
  message: PreferencesMessage,
  shares: { value: ({ model }) => model, receives: ["SelectedUser", "SelectedTheme"] }
}).make({
  init: () => ({ user: "hanne" as const, theme: "system" as const }),
  update: {
    SelectedUser: ($, { user }) => $.evolve({ user }),
    SelectedTheme: ($, { theme }) => $.evolve({ theme })
  }
})
