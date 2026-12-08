import { UserId } from "@claim-intake/domain"
import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"

export const Theme = Schema.Literals(["system", "light", "dark"])
export type Theme = typeof Theme.Type

export const StoredPreferences = Schema.Struct({ user: UserId, theme: Theme })
export type StoredPreferences = typeof StoredPreferences.Type

const storageKey = "claim-intake/preferences"
const defaults: StoredPreferences = { user: "hanne", theme: "system" }

/** Read once by the entry module, before mounting; falls back to the defaults. */
export const readStoredPreferences = (): StoredPreferences => {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey)
    return raw == null ? defaults : Schema.decodeUnknownSync(StoredPreferences)(JSON.parse(raw))
  } catch {
    return defaults
  }
}

/** Writes the preferences to localStorage. A full or blocked storage is ignored. */
const SavePreferences = Command.make(
  "preferences/SavePreferences",
  { args: StoredPreferences, mode: "switch" },
  (preferences) =>
    Effect.sync(() => {
      try {
        globalThis.localStorage?.setItem(storageKey, JSON.stringify(preferences))
      } catch {
        // Private mode or quota: the choice still holds for this session.
      }
    })
)

export const PreferencesMessage = UiSchema.TaggedEnum({
  SelectedUser: { user: UserId },
  SelectedTheme: { theme: Theme }
})

/**
 * App-wide state: who is acting (the demo has no login, just a switcher) and
 * the colour theme, persisted in localStorage. Hosted on the root with
 * `Component.provide`; readers use `reads: { preferences: Preferences }` and
 * `$.send(Preferences, …)`.
 */
export const Preferences = Component.define({
  name: "Preferences",
  props: Schema.Struct({ initial: Schema.optional(StoredPreferences) }),
  model: StoredPreferences,
  message: PreferencesMessage,
  shares: { value: ({ model }) => model, receives: ["SelectedUser", "SelectedTheme"] }
}).make({
  init: ($) => $.props.initial ?? defaults,
  update: {
    SelectedUser: ($, { user }) =>
      $.evolve({ user }).run(SavePreferences.make({ ...$.model, user }).pipe(Command.asNoop)),
    SelectedTheme: ($, { theme }) =>
      $.evolve({ theme }).run(SavePreferences.make({ ...$.model, theme }).pipe(Command.asNoop))
  }
})
