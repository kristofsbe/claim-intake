/**
 * Typed errors of the document-preparation and OCR services.
 */
import { Schema } from "effect"

/** The media type isn't supported or the file can't be read as that type. */
export class UnsupportedDocument extends Schema.TaggedError<UnsupportedDocument>()("UnsupportedDocument", {
  mediaType: Schema.String,
  message: Schema.String
}) {}

/** The document has more pages than the intake accepts. */
export class TooManyPages extends Schema.TaggedError<TooManyPages>()("TooManyPages", {
  pages: Schema.Int,
  maxPages: Schema.Int
}) {}

/** An external tool (tesseract, poppler, ImageMagick) failed to run or exited non-zero. */
export class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  tool: Schema.String,
  args: Schema.Array(Schema.String),
  exitCode: Schema.NullOr(Schema.Int),
  stderr: Schema.String,
  message: Schema.String
}) {}

/** Reading or writing the working files failed. */
export class DocumentIoError extends Schema.TaggedError<DocumentIoError>()("DocumentIoError", {
  path: Schema.String,
  message: Schema.String
}) {}

/** Tool output couldn't be parsed. */
export class OcrParseError extends Schema.TaggedError<OcrParseError>()("OcrParseError", {
  source: Schema.String,
  message: Schema.String
}) {}

export type PrepareError = UnsupportedDocument | TooManyPages | ToolError | DocumentIoError
export type OcrError = ToolError | OcrParseError | DocumentIoError
