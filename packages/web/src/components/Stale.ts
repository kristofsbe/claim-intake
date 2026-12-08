/**
 * Keeps a screen up when a background re-fetch fails: a query result that is a
 * Failure with a previous Success renders that Success, with a small banner.
 */
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"

/** The result to render (the previous Success when a re-fetch failed) and whether it is stale. */
export const withPrevious = <A, E>(
  result: AsyncResult.AsyncResult<A, E>
): { readonly result: AsyncResult.AsyncResult<A, E>; readonly stale: boolean } =>
  AsyncResult.isFailure(result) && Option.isSome(result.previousSuccess)
    ? { result: result.previousSuccess.value, stale: true }
    : { result, stale: false }

/** "Connection lost — retrying", shown above a screen rendered from stale data. */
export const ConnectionLost = <M>(h: Html.H<M>) =>
  h.div
    .class("banner", "banner-warn", "connection-lost")
    .attrs({ role: "status", "data-testid": "connection-lost" })
    .children(Icon(h, "alert"), h.span("Connection lost — retrying. Showing the last data received."))
