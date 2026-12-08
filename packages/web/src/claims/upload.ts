/**
 * `POST /v1/claims` with upload progress. `effect/http` has no progress events
 * (fetch can't report upload progress), so this one request goes through
 * `XMLHttpRequest`, wrapped in a Stream: progress events, then the result.
 * Interrupting the Stream aborts the request.
 *
 * The response is decoded with the contract's `UploadResult` and
 * `InvalidUpload` Schemas, so it stays as typed as the derived client.
 */
import { InvalidUpload, UploadResult } from "@claim-intake/domain"
import { Effect, Option, Queue, Schema, Stream } from "effect"

export type UploadEvent =
  | { readonly _tag: "Progress"; readonly loaded: number; readonly total: number }
  | { readonly _tag: "Uploaded"; readonly result: UploadResult }
  | { readonly _tag: "Failed"; readonly reason: string }

const decodeResult = Schema.decodeUnknownOption(UploadResult)
const decodeInvalid = Schema.decodeUnknownOption(InvalidUpload)

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const outcome = (xhr: XMLHttpRequest): UploadEvent => {
  const body = parse(xhr.responseText)
  if (xhr.status >= 200 && xhr.status < 300) {
    return Option.match(decodeResult(body), {
      onNone: () => ({ _tag: "Failed", reason: "The server's answer wasn't understood." }),
      onSome: (result) => ({ _tag: "Uploaded", result })
    })
  }
  if (xhr.status === 413) return { _tag: "Failed", reason: "The file is larger than the server accepts (10 MB)." }
  return Option.match(decodeInvalid(body), {
    onNone: () => ({ _tag: "Failed", reason: `The upload failed (HTTP ${xhr.status || "error"}).` }),
    onSome: (error) => ({ _tag: "Failed", reason: error.message })
  })
}

export const uploadWithProgress = (file: File, url = "/v1/claims"): Stream.Stream<UploadEvent> =>
  Stream.callback<UploadEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const xhr = new XMLHttpRequest()
        const finish = (event: UploadEvent) => {
          Queue.offerUnsafe(queue, event)
          Queue.endUnsafe(queue)
        }
        xhr.upload.addEventListener("progress", (e) =>
          Queue.offerUnsafe(queue, {
            _tag: "Progress",
            loaded: e.loaded,
            total: e.lengthComputable ? e.total : file.size
          })
        )
        xhr.addEventListener("load", () => finish(outcome(xhr)))
        xhr.addEventListener("error", () =>
          finish({ _tag: "Failed", reason: "The upload failed: the API is unreachable." })
        )
        xhr.addEventListener("abort", () => finish({ _tag: "Failed", reason: "The upload was cancelled." }))
        const body = new FormData()
        body.append("file", file, file.name)
        xhr.open("POST", url)
        xhr.setRequestHeader("accept", "application/json")
        xhr.send(body)
        return xhr
      }),
      (xhr) =>
        Effect.sync(() => {
          if (xhr.readyState !== XMLHttpRequest.DONE) xhr.abort()
        })
    )
  )
