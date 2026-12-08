/**
 * The generated intake documents in `data/documents/` and their ground truth.
 * An upload that matches one (same bytes, or a file name starting with its id
 * such as `doc-003.pdf`) becomes a claim with the truth's values and boxes, so
 * the stub shows real pages with real evidence boxes. Anything else is
 * classified as "other" and closed as not a claim.
 *
 * Page images: images are served as uploaded; PDFs are rendered with
 * `pdftoppm` (poppler) into a temp directory.
 */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { GroundTruth } from "@claim-intake/domain"
import { Schema } from "effect"
import { dataDir } from "./reference.ts"

const docsDir = join(dataDir, "documents")
export const workDir = join(tmpdir(), "claim-intake-stub")
mkdirSync(workDir, { recursive: true })

export interface KnownDocument {
  readonly truth: GroundTruth
  readonly path: string
  readonly sha256: string
}

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

const loadDocuments = (): ReadonlyArray<KnownDocument> => {
  try {
    return readdirSync(docsDir)
      .filter((f) => f.endsWith(".truth.json"))
      .sort()
      .flatMap((f) => {
        try {
          const truth = Schema.decodeUnknownSync(GroundTruth)(JSON.parse(readFileSync(join(docsDir, f), "utf8")))
          const path = join(docsDir, truth.file)
          return [{ truth, path, sha256: sha256(readFileSync(path)) }]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

export const knownDocuments = loadDocuments()

export const matchDocument = (fileName: string, hash: string): KnownDocument | undefined =>
  knownDocuments.find((d) => d.sha256 === hash) ??
  knownDocuments.find((d) => fileName.toLowerCase().startsWith(d.truth.id))

/** Documents tagged `demo`, for "Play demo". */
export const demoDocuments = knownDocuments.filter((d) => d.truth.tags.includes("demo"))

// ---------------------------------------------------------------------------
// Page images

export interface Page {
  readonly file: string
  readonly contentType: string
  readonly width: number
  readonly height: number
}

/** Width and height of a PNG or JPEG, from its header. */
export const imageSize = (bytes: Uint8Array): { width: number; height: number } | undefined => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return { width: view.getUint32(16), height: view.getUint32(20) }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return undefined
      const marker = bytes[i + 1] ?? 0
      const length = view.getUint16(i + 2)
      // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: view.getUint16(i + 5), width: view.getUint16(i + 7) }
      }
      i += 2 + length
    }
  }
  return undefined
}

const run = promisify(execFile)

/** Page images for an uploaded file, written to the work directory. */
export const preparePages = async (id: string, bytes: Uint8Array, mediaType: string): Promise<ReadonlyArray<Page>> => {
  if (mediaType === "image/png" || mediaType === "image/jpeg") {
    const file = join(workDir, `${id}-1.${mediaType === "image/png" ? "png" : "jpg"}`)
    await writeFile(file, bytes)
    const size = imageSize(bytes) ?? { width: 1240, height: 1754 }
    return [{ file, contentType: mediaType, ...size }]
  }
  const pdf = join(workDir, `${id}.pdf`)
  await writeFile(pdf, bytes)
  try {
    await run("pdftoppm", ["-png", "-r", "110", pdf, join(workDir, id)])
  } catch (error) {
    console.warn(`stub: pdftoppm failed for ${id}: ${String(error).slice(0, 120)}`)
    return []
  }
  const files = readdirSync(workDir)
    .filter((f) => f.startsWith(`${id}-`) && f.endsWith(".png"))
    .sort()
  return Promise.all(
    files.map(async (f) => {
      const file = join(workDir, f)
      const size = imageSize(await readFile(file)) ?? { width: 1240, height: 1754 }
      return { file, contentType: "image/png", ...size }
    })
  )
}
