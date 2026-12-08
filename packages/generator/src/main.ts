/**
 * Generates the registry and the 40 intake documents with their ground truth.
 *
 *   pnpm --filter @claim-intake/generator generate
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Catalog } from "@claim-intake/domain/Catalog"
import { DocumentsMeta, GroundTruth, type TruthBox } from "@claim-intake/domain/GroundTruth"
import type { WarrantyClaim } from "@claim-intake/domain/WarrantyClaim"
import { fieldPaths, getFieldValue } from "@claim-intake/domain/WarrantyClaim"
import { Schema } from "effect"
import type { Browser } from "playwright"
import { dataDir, loadCatalog } from "./catalog.ts"
import { buildClaimDoc } from "./content.ts"
import { degradePdfPage } from "./degrade.ts"
import { ardenneForm, genericForm, noordwindForm, type Rendered } from "./forms.ts"
import { documentHtml } from "./html.ts"
import { claimLetter } from "./letters.ts"
import { renderNonClaim } from "./nonclaims.ts"
import { computeExpectedDecision, computeExpectedRules } from "./oracle.ts"
import { buildRegistry, type GeneratedRegistry, writeRegistry } from "./registry.ts"
import { renderPdf, withBrowser } from "./render.ts"
import { hashSeed } from "./rng.ts"
import { type ClaimScenario, type Scenario, scenarios } from "./scenarios.ts"

export const GENERATOR_VERSION = "1.0.0"
export const documentsDir = `${dataDir}/documents`

const round = (n: number) => Math.round(n * 100_000) / 100_000

const documentTypeOf = (s: Scenario): GroundTruth["documentType"] => {
  if (s.kind === "claim") return s.layout === "letter" ? "letter_claim" : "claim_form"
  return s.layout === "invoice" ? "invoice" : s.layout === "appliance_photo" ? "appliance_photo" : "other"
}

const claimTemplate = (layout: ClaimScenario["layout"]) =>
  ({
    noordwind_form: noordwindForm,
    ardenne_form: ardenneForm,
    generic_installer_form: genericForm,
    letter: claimLetter
  })[layout]

/** Every non-null value (except the inferred language) must have exactly one box, and vice versa. */
const checkBoxCoverage = (id: string, values: WarrantyClaim, boxes: Record<string, TruthBox>) => {
  for (const path of fieldPaths(values)) {
    const value = getFieldValue(values, path)
    const hasBox = path in boxes
    if (path === "submitterLanguage") {
      if (hasBox) throw new Error(`${id}: submitterLanguage should not have a box`)
      continue
    }
    if (value !== null && !hasBox) throw new Error(`${id}: ${path} has a value but no box`)
    if (value === null && hasBox) throw new Error(`${id}: ${path} has a box but no value`)
  }
}

const generateOne = async (
  browser: Browser,
  catalog: Catalog,
  generated: GeneratedRegistry,
  scenario: Scenario,
  workDir: string
): Promise<GroundTruth> => {
  let rendered: Rendered & { readonly size?: { readonly widthMm: number; readonly heightMm: number } }
  let values: WarrantyClaim | null = null
  let handwritten = false
  if (scenario.kind === "claim") {
    const binding = generated.claims.get(scenario.id)
    if (!binding) throw new Error(`no registry binding for ${scenario.id}`)
    const doc = buildClaimDoc(catalog, scenario, binding, binding.site)
    rendered = claimTemplate(scenario.layout)(doc)
    values = doc.values
    handwritten = scenario.handwritten === true
  } else {
    const binding = generated.nonClaims.get(scenario.id)
    if (!binding) throw new Error(`no registry binding for ${scenario.id}`)
    rendered = renderNonClaim(scenario, binding, catalog)
  }

  const html = documentHtml({
    body: rendered.body,
    css: rendered.css,
    handwritten,
    lang: scenario.templateLanguage,
    ...(rendered.size ? { size: rendered.size } : {})
  })
  const pdfPath = scenario.degrade ? join(workDir, `${scenario.id}.pdf`) : join(documentsDir, `${scenario.id}.pdf`)
  const result = await renderPdf(browser, html, pdfPath)

  let file = `${scenario.id}.pdf`
  let mediaType: GroundTruth["mediaType"] = "application/pdf"
  let pages = result.pages
  let degradation: GroundTruth["degradation"] = null
  let mapBox = (b: TruthBox["box"]) => b
  let approximate = false
  if (scenario.degrade) {
    if (result.pages !== 1) throw new Error(`${scenario.id}: only single-page documents can be degraded`)
    const ext = scenario.degrade.format === "jpg" ? "jpg" : "png"
    file = `${scenario.id}.${ext}`
    mediaType = ext === "jpg" ? "image/jpeg" : "image/png"
    const d = degradePdfPage(pdfPath, join(documentsDir, file), scenario.degrade, hashSeed(`${scenario.id}:degrade`))
    pages = 1
    degradation = d.degradation
    mapBox = d.mapBox
    approximate = d.degradation.perspective
  }

  const boxes: Record<string, TruthBox> = {}
  if (values !== null) {
    for (const m of result.boxes) {
      const mapped = mapBox({ x: m.x, y: m.y, width: m.width, height: m.height })
      const box = { x: round(mapped.x), y: round(mapped.y), width: round(mapped.width), height: round(mapped.height) }
      for (const field of m.fields) {
        if (field in boxes) throw new Error(`${scenario.id}: field ${field} appears twice on the page`)
        boxes[field] = { page: m.page, box, approximate }
      }
    }
    checkBoxCoverage(scenario.id, values, boxes)
  }

  let expectedRules: GroundTruth["expectedRules"] = null
  let expectedDecision: GroundTruth["expectedDecision"] = null
  if (scenario.kind === "claim" && values !== null) {
    expectedRules = computeExpectedRules(catalog, generated.registry, values, scenario.receivedDate)
    expectedDecision = computeExpectedDecision(expectedRules, values.totalAmount)
    if (expectedDecision !== scenario.expect.decision) {
      throw new Error(
        `${scenario.id}: scenario expects ${scenario.expect.decision} but the rules give ${expectedDecision} (${JSON.stringify(expectedRules)})`
      )
    }
    for (const [rule, status] of Object.entries(scenario.expect.rules ?? {})) {
      if (expectedRules[rule as keyof typeof expectedRules] !== status) {
        throw new Error(`${scenario.id}: scenario expects ${rule}=${status} but got ${JSON.stringify(expectedRules)}`)
      }
    }
  }

  const truth: GroundTruth = {
    id: scenario.id,
    file,
    mediaType,
    pages,
    documentType: documentTypeOf(scenario),
    layout: scenario.layout,
    templateLanguage: scenario.templateLanguage,
    fillLanguage: scenario.fillLanguage,
    handwritten,
    degradation,
    receivedDate: scenario.receivedDate,
    values,
    boxes,
    expectedRules,
    expectedDecision,
    tags: [...scenario.tags, ...(scenario.demo ? ["demo"] : [])],
    notes: scenario.notes
  }
  return Schema.decodeUnknownSync(GroundTruth)(truth)
}

const main = async () => {
  const catalog = loadCatalog()
  const generated = buildRegistry(catalog)
  writeRegistry(generated.registry)

  // `node src/main.ts doc-004 doc-008` regenerates only those documents.
  const only = process.argv.slice(2)
  const selected = only.length > 0 ? scenarios.filter((s) => only.includes(s.id)) : scenarios
  const selectedIds = new Set(selected.map((s) => s.id))

  mkdirSync(documentsDir, { recursive: true })
  for (const f of readdirSync(documentsDir)) {
    const m = /^(doc-\d+)\./.exec(f)
    if (m && (only.length === 0 || selectedIds.has(m[1] as string))) rmSync(join(documentsDir, f))
  }
  const workDir = join(tmpdir(), `claim-intake-gen-${process.pid}`)
  mkdirSync(workDir, { recursive: true })
  const truths: Array<GroundTruth> = []
  try {
    await withBrowser(async (browser) => {
      for (const scenario of selected) {
        const truth = await generateOne(browser, catalog, generated, scenario, workDir)
        writeFileSync(join(documentsDir, `${scenario.id}.truth.json`), `${JSON.stringify(truth, null, 2)}\n`)
        truths.push(truth)
        console.log(
          `${truth.id}  ${truth.layout.padEnd(22)} ${truth.templateLanguage}/${truth.fillLanguage}  ${truth.file.padEnd(12)} ` +
            `${(truth.expectedDecision ?? "non-claim").padEnd(14)} ${truth.tags.join(",")}`
        )
      }
    })
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  const meta: DocumentsMeta = {
    generator_version: GENERATOR_VERSION,
    generated_at: new Date().toISOString(),
    reviewed_by_human: false,
    documents: scenarios
      .filter((s) => existsSync(join(documentsDir, `${s.id}.truth.json`)))
      .map((s) => {
        const truth = JSON.parse(readFileSync(join(documentsDir, `${s.id}.truth.json`), "utf8")) as { file: string }
        return { id: s.id, file: truth.file, truth: `${s.id}.truth.json`, smoke: s.smoke === true }
      })
  }
  writeFileSync(
    join(documentsDir, "meta.json"),
    `${JSON.stringify(Schema.decodeUnknownSync(DocumentsMeta)(meta), null, 2)}\n`
  )
  console.log(`\n${truths.length} documents written to ${documentsDir} (meta lists ${meta.documents.length})`)
}

await main()
