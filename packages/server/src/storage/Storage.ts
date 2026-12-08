/**
 * Document storage on a local disk volume, content-addressed by SHA-256 so the
 * same upload always maps to the same file (and the same claim).
 */

import { createHash } from "node:crypto"
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { AppConfig } from "../config/AppConfig.ts"

export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  message: Schema.String,
  cause: Schema.Defect()
}) {}

export interface StoredFile {
  readonly sha256: string
  readonly path: string
}

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

const extensionFor = (mediaType: string) =>
  mediaType === "application/pdf"
    ? "pdf"
    : mediaType === "image/png"
      ? "png"
      : mediaType === "image/jpeg"
        ? "jpg"
        : "bin"

export class Storage extends Context.Service<
  Storage,
  {
    put(bytes: Uint8Array, mediaType: string): Effect.Effect<StoredFile, StorageError>
    read(path: string): Effect.Effect<Uint8Array, StorageError>
    /** Directory for derived artefacts of one document (rendered pages, OCR). */
    workDir(sha: string): string
  }
>()("claim-intake/storage/Storage") {
  static readonly layer = Layer.effect(
    Storage,
    Effect.gen(function* () {
      const { storageDir } = yield* AppConfig
      const put = Effect.fn("Storage.put")(function* (bytes: Uint8Array, mediaType: string) {
        const sha = sha256(bytes)
        const path = join(storageDir, "originals", sha.slice(0, 2), `${sha}.${extensionFor(mediaType)}`)
        yield* Effect.tryPromise({
          try: async () => {
            await mkdir(dirname(path), { recursive: true })
            // Content-addressed: an existing file already has these bytes. Write
            // new ones to a temp file and rename, so readers never see a partial file.
            if (
              await stat(path).then(
                () => true,
                () => false
              )
            )
              return
            const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
            await writeFile(tmp, bytes)
            await rename(tmp, path)
          },
          catch: (cause) => new StorageError({ message: `Could not store ${path}`, cause })
        })
        return { sha256: sha, path }
      })
      const read = (path: string) =>
        Effect.tryPromise({
          try: () => readFile(path).then((b) => new Uint8Array(b)),
          catch: (cause) => new StorageError({ message: `Could not read ${path}`, cause })
        })
      return Storage.of({ put, read, workDir: (sha) => join(storageDir, "work", sha) })
    })
  )
}
