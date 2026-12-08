/**
 * Runs the external command-line tools (tesseract, poppler, ImageMagick) and
 * collects their output, mapping failures to a typed `ToolError`.
 */
import { Effect, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { ToolError } from "./Errors.ts"

export interface ToolOutput {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

export interface RunOptions {
  /** Exit codes that count as success (default `[0]`). */
  readonly okExitCodes?: ReadonlyArray<number>
  readonly env?: Record<string, string>
}

const truncate = (s: string, max = 2000) => (s.length > max ? `${s.slice(0, max)}…` : s)

/**
 * Run `tool args…`, wait for it to exit and return stdout/stderr. Fails with
 * `ToolError` when the tool can't be spawned or exits with an unexpected code.
 */
export const runTool = Effect.fnUntraced(function* (
  tool: string,
  args: ReadonlyArray<string>,
  options?: RunOptions
): Effect.fn.Return<ToolOutput, ToolError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const fail = (exitCode: number | null, stderr: string, message: string) =>
    new ToolError({ tool, args: [...args], exitCode, stderr: truncate(stderr), message })

  // ImageMagick resource caps against decompression bombs (uploads are
  // already restricted to real PDF/PNG/JPEG by their magic bytes).
  const limits =
    tool === "magick"
      ? {
          MAGICK_MEMORY_LIMIT: "512MiB",
          MAGICK_MAP_LIMIT: "1GiB",
          MAGICK_AREA_LIMIT: "128MP",
          MAGICK_DISK_LIMIT: "2GiB",
          MAGICK_TIME_LIMIT: "120"
        }
      : {}
  const env = { ...limits, ...options?.env }
  const command = ChildProcess.make(tool, [...args], {
    ...(Object.keys(env).length > 0 ? { env, extendEnv: true } : {})
  })
  const output = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command)
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode
        ],
        { concurrency: "unbounded" }
      )
      return { stdout, stderr, exitCode: Number(exitCode) }
    })
  ).pipe(
    Effect.mapError((cause) => fail(null, "", `failed to run ${tool}: ${cause.message}`)),
    Effect.timeoutOrElse({
      duration: "3 minutes",
      orElse: () => Effect.fail(fail(null, "", `${tool} timed out after 3 minutes`))
    })
  )

  const ok = options?.okExitCodes ?? [0]
  if (!ok.includes(output.exitCode)) {
    return yield* fail(output.exitCode, output.stderr, `${tool} exited with code ${output.exitCode}`)
  }
  return output
})
