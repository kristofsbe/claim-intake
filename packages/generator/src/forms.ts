/** The three claim form layouts: Noordwind, Ardenne Thermique and the generic Calora installer form. */
import type { ClaimDoc } from "./content.ts"
import { checkboxes, esc, logos, signatureSvg, v } from "./html.ts"
import { formatDate, formatEur, formatHours, L } from "./i18n.ts"
import { LABOUR_RATE } from "./oracle.ts"

export interface Rendered {
  readonly body: string
  readonly css: string
}

const fictional = { nl: "fictief", fr: "fictif", en: "fictional" } as const

/** Part lines as table rows, padded with empty rows. */
const partRows = (doc: ClaimDoc, minRows: number, cols: "3" | "4" = "3"): string => {
  const rows = doc.values.parts.map(
    (p, i) => `<tr>
      ${cols === "4" ? `<td class="c">${i + 1}</td>` : ""}
      <td>${v(`parts.${i}.partNumber`, p.partNumber)}</td>
      <td>${v(`parts.${i}.description`, p.description)}</td>
      <td class="num">${v(`parts.${i}.amount`, p.amount === null ? null : formatEur(p.amount, doc.lang))}</td>
    </tr>`
  )
  for (let i = rows.length; i < minRows; i++) {
    rows.push(`<tr class="empty">${cols === "4" ? `<td class="c">${i + 1}</td>` : ""}<td></td><td></td><td></td></tr>`)
  }
  return rows.join("")
}

const totalText = (doc: ClaimDoc) => formatEur(doc.values.totalAmount ?? 0, doc.lang)
const hoursText = (doc: ClaimDoc) => formatHours(doc.values.labourHours ?? 0, doc.lang)
const d = (doc: ClaimDoc, iso: string | null) => (iso === null ? null : formatDate(iso, doc.lang))
const installerFields = ["submitterCompany", "installerName"] as const

// ── Noordwind ───────────────────────────────────────────────────────────────

const nwCss = `
.nw { padding: 13mm 14mm 10mm; }
.nw-head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #0b6e75; padding-bottom: 4mm; }
.nw-logo { display: flex; gap: 10px; align-items: center; }
.nw-word, .hw .v.nw-word { font-family: "Plex", sans-serif; font-size: 25pt; font-weight: 700; color: #0b6e75; letter-spacing: -0.5px; line-height: 1 }
.nw-tag { font-size: 7.5pt; color: #4b7d80; margin-top: 3px; letter-spacing: 0.4px }
.nw-title { text-align: right }
.nw-title .t { font-size: 16pt; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #123 }
.nw-title .sub { font-size: 8.5pt; color: #555 }
.nw-title .code { font-size: 7.5pt; color: #0b6e75; margin-top: 2px }
.nw-file { display: flex; justify-content: space-between; align-items: center; margin: 3mm 0 1mm; font-size: 7.5pt; color: #555 }
.nw-file .box { width: 52mm; height: 7mm; border: 1px solid #9bb; background: #f3f8f8 }
.hint { font-size: 7.5pt; color: #555; margin: 0 0 2mm }
.nw section { margin-top: 3mm; }
.nw h2 { margin: 0 0 1.2mm; font-size: 9pt; text-transform: uppercase; letter-spacing: 0.6px; color: #fff; background: #0b6e75; padding: 1.2mm 2.5mm; display: flex; gap: 6px }
.nw h2 .n { background: #fff; color: #0b6e75; border-radius: 50%; width: 15px; height: 15px; display: inline-flex; align-items: center; justify-content: center; font-size: 8pt }
.grid { display: grid; gap: 0; border-top: 1px solid #9fbfc0; border-left: 1px solid #9fbfc0 }
.g3 { grid-template-columns: 2fr 1fr 1.2fr }
.g2 { grid-template-columns: 1fr 1fr }
.cell { border-right: 1px solid #9fbfc0; border-bottom: 1px solid #9fbfc0; padding: 1mm 2mm 1.4mm; min-height: 10.5mm }
.cell label { display: block; font-size: 6.8pt; text-transform: uppercase; letter-spacing: 0.4px; color: #3d6f72; margin-bottom: 0.6mm }
.cell .val { font-size: 10pt; min-height: 5mm }
.span2 { grid-column: span 2 } .span3 { grid-column: span 3 }
.tall { min-height: 19mm }
table.parts { width: 100%; border-collapse: collapse; font-size: 9.5pt }
table.parts th { background: #e3f1f1; color: #20494b; font-size: 7.5pt; text-transform: uppercase; text-align: left; padding: 1.2mm 2mm; border: 1px solid #9fbfc0 }
table.parts td { border: 1px solid #9fbfc0; padding: 1.3mm 2mm; height: 7.5mm }
table.parts td.num, table.parts th.num { text-align: right; width: 34mm }
table.parts td:first-child { width: 38mm }
.sums { display: grid; grid-template-columns: 1fr 34mm; margin-top: -1px }
.sums div { border: 1px solid #9fbfc0; border-top: none; padding: 1.3mm 2mm; min-height: 7.5mm }
.sums .lab { text-align: right; font-size: 8.5pt; color: #333; border-right: none }
.sums .amt { text-align: right }
.sums .tot { font-weight: 700; background: #f3f8f8 }
.decl { font-size: 7.5pt; color: #444; margin: 3mm 0 1.5mm }
.signrow { display: grid; grid-template-columns: 1fr 1fr 1.4fr; gap: 4mm }
.signrow .cell { border: 1px solid #9fbfc0; min-height: 17mm; position: relative }
.sig { position: absolute; left: 8mm; top: 4mm }
.office { margin-top: 3mm; border: 1px dashed #9fbfc0; padding: 1.5mm 2mm; font-size: 7pt; color: #6a8c8e; display: flex; gap: 8mm }

.foot { position: absolute; bottom: 7mm; left: 14mm; right: 14mm; font-size: 6.8pt; color: #6b8a8c; display: flex; justify-content: space-between; border-top: 1px solid #cfe0e0; padding-top: 1.5mm }
`

export const noordwindForm = (doc: ClaimDoc): Rendered => {
  const t = doc.t
  const x = doc.values
  const serialLabel = doc.replacementSerial ? L.serialFailed[t] : L.serial[t]
  const body = `<div class="page nw">
  <div class="nw-head">
    <div class="nw-logo">${logos.noordwind}<div>${v("brand", x.brand, "nw-word")}<div class="nw-tag">WARMTEPOMPEN · POMPES À CHALEUR · HEAT PUMPS</div></div></div>
    <div class="nw-title"><div class="t">${L.claimTitle[t]}</div><div class="sub">${L.forInstallers[t]}</div><div class="code">NW-GA-07 · v3.2</div></div>
  </div>
  <div class="nw-file"><span>${L.fileNo[t]}</span><span class="box"></span></div>
  <p class="hint">${L.fillInCapitals[t]}</p>
  <section><h2><span class="n">1</span>${L.installer[t]}</h2>
    <div class="grid g3">
      <div class="cell span2"><label>${L.company[t]}</label><div class="val">${v(installerFields, x.submitterCompany)}</div></div>
      <div class="cell"><label>${L.vat[t]}</label><div class="val">${v("installerVat", x.installerVat)}</div></div>
      <div class="cell"><label>${L.email[t]}</label><div class="val">${v("submitterEmail", x.submitterEmail)}</div></div>
      <div class="cell"><label>${L.phone[t]}</label><div class="val">${v("submitterPhone", x.submitterPhone)}</div></div>
      <div class="cell"><label>${L.contactPerson[t]}</label><div class="val">${v("submitterName", x.submitterName)}</div></div>
    </div>
  </section>
  <section><h2><span class="n">2</span>${L.site[t]}</h2>
    <div class="grid g3">
      <div class="cell span2"><label>${L.address[t]}</label><div class="val">${v("siteAddress", x.siteAddress)}</div></div>
      <div class="cell"><label>${L.customer[t]}</label><div class="val">${v([], doc.customer.name)}</div></div>
    </div>
  </section>
  <section><h2><span class="n">3</span>${L.appliance[t]}</h2>
    <div class="grid g3">
      <div class="cell"><label>${serialLabel}</label><div class="val">${v("serialNumber", doc.serialPrinted)}</div></div>
      <div class="cell"><label>${L.model[t]}</label><div class="val">${v("model", x.model)}</div></div>
      <div class="cell"><label>${L.installDate[t]}</label><div class="val">${v("installDate", d(doc, x.installDate))}</div></div>
      ${doc.replacementSerial ? `<div class="cell span3"><label>${L.serialReplacement[t]}</label><div class="val">${v([], doc.replacementSerial)}</div></div>` : ""}
    </div>
  </section>
  <section><h2><span class="n">4</span>${L.fault[t]}</h2>
    <div class="grid g3">
      <div class="cell"><label>${L.failureDate[t]}</label><div class="val">${v("failureDate", d(doc, x.failureDate))}</div></div>
      <div class="cell span2"><label>${L.errorCode[t]}</label><div class="val">${v("errorCode", x.errorCode)}</div></div>
      <div class="cell span3 tall"><label>${L.description[t]}</label><div class="val">${v("faultDescription", x.faultDescription)}</div></div>
    </div>
  </section>
  <section><h2><span class="n">5</span>${L.partsLabour[t]}</h2>
    <table class="parts"><tr><th>${L.partNo[t]}</th><th>${L.partDescription[t]}</th><th class="num">${L.amountExVat[t]}</th></tr>
      ${partRows(doc, 3)}
    </table>
    <div class="sums">
      <div class="lab">${L.labourHours[t]}: ${v("labourHours", hoursText(doc))} ${L.hoursUnit[t]} × ${formatEur(LABOUR_RATE, t)}</div><div class="amt">${esc(formatEur(doc.labourAmount, doc.lang))}</div>
      <div class="lab tot">${L.total[t]}</div><div class="amt tot">${v("totalAmount", totalText(doc))}</div>
      <div class="lab">${L.invoiceNo[t]}</div><div class="amt">${v("invoiceNumber", x.invoiceNumber)}</div>
    </div>
  </section>
  <p class="decl">${L.declaration[t]}</p>
  <div class="signrow">
    <div class="cell"><label>${L.place[t]}</label><div class="val">${v([], doc.installerAddress.postalCity.replace(/^\d+ /, ""))}</div></div>
    <div class="cell"><label>${L.date[t]}</label><div class="val">${v([], formatDate(doc.writtenDate, doc.lang))}</div></div>
    <div class="cell"><label>${L.signature[t]}</label>${signatureSvg(doc.seed)}</div>
  </div>
  <div class="office"><b>${L.officeOnly[t]}</b><span><i class="cb"></i>${L.received[t]}</span><span><i class="cb"></i>${L.approved[t]}</span><span><i class="cb"></i>${L.refused[t]}</span></div>
  <div class="foot"><span>Noordwind NV · Havenlaan 88 · 8400 Oostende (${fictional[t]}) · garantie@noordwind.example</span><span>${L.page[t]} 1/1</span></div>
</div>`
  return { body, css: nwCss }
}

// ── Ardenne Thermique ───────────────────────────────────────────────────────

const atCss = `
.at { padding: 12mm 15mm 10mm; font-family: "Plex", sans-serif }
.at-head { display: grid; grid-template-columns: auto 1fr auto; gap: 4mm; align-items: center; }
.at-word, .hw .v.at-word { font-family: "Lora", serif; font-size: 20pt; font-weight: 700; color: #7d1a12; font-variant: small-caps; letter-spacing: 0.5px; line-height: 1 }
.at-base { font-size: 7.5pt; color: #8a5a50 }
.at-ref { border: 1.5px solid #7d1a12; padding: 1.5mm 3mm; font-size: 7.5pt; color: #7d1a12; text-align: center }
.at-ref b { display: block; font-size: 10pt }
.at-title { margin: 4mm 0 1mm; font-family: "Lora", serif; font-size: 15pt; color: #222; border-bottom: 1px solid #d7b8b2; padding-bottom: 1.5mm }
.at-sub { font-size: 8pt; color: #8a5a50; margin-bottom: 2mm }
.at h3 { font-family: "Lora", serif; font-size: 10.5pt; color: #7d1a12; margin: 4mm 0 1.5mm; display: flex; align-items: center; gap: 2mm }
.at h3 .k { width: 16px; height: 16px; border-radius: 50%; background: #7d1a12; color: #fff; display: inline-flex; align-items: center; justify-content: center; font-size: 8pt; font-family: "Plex", sans-serif }
.row { display: flex; gap: 5mm; margin: 0 0 2.2mm }
.line { display: flex; align-items: baseline; flex: 1; gap: 2mm; min-width: 0 }
.line .lab { font-size: 8pt; color: #444; white-space: nowrap }
.line .fill { flex: 1; border-bottom: 1px dotted #7d1a12; min-height: 5.5mm; padding: 0 1mm; font-size: 10pt }
.descbox { border: 1px solid #d7b8b2; min-height: 18mm; padding: 1.5mm 2mm; font-size: 10pt; background: #fffaf8 }
table.at-parts { width: 100%; border-collapse: collapse; font-size: 9.5pt; margin-top: 1mm }
table.at-parts th { background: #7d1a12; color: #fff; font-weight: 600; font-size: 7.5pt; padding: 1.3mm 2mm; text-align: left }
table.at-parts td { border-bottom: 1px solid #d7b8b2; padding: 1.4mm 2mm; height: 7.5mm }
table.at-parts td.c { width: 8mm; color: #999; font-size: 8pt }
table.at-parts td.num, table.at-parts th.num { text-align: right; width: 34mm }
table.at-parts td:nth-child(2) { width: 40mm }
.at-sum { display: flex; justify-content: flex-end; margin-top: 2mm }
.at-sum table { border-collapse: collapse; font-size: 9.5pt; min-width: 100mm }
.at-sum td { padding: 1.3mm 2mm; border-bottom: 1px solid #eee }
.at-sum td.num { text-align: right; width: 34mm }
.at-sum tr.tot td { font-weight: 700; border-top: 1.5px solid #7d1a12; border-bottom: none; background: #fbeeea }
.at-decl { font-size: 7.5pt; color: #444; margin: 4mm 0 2mm; font-style: italic }
.at-sign { display: grid; grid-template-columns: 1fr 1.3fr; gap: 6mm }
.at-sign .box { border: 1px solid #d7b8b2; min-height: 22mm; position: relative; padding: 1.5mm 2mm; font-size: 7.5pt; color: #7d1a12 }
.cgv { font-size: 6.6pt; color: #666; columns: 2; column-gap: 6mm; margin-top: 5mm; text-align: justify }
.cgv h4 { font-size: 7.5pt; margin: 0 0 1mm; color: #7d1a12; column-span: all }
.at-foot { position: absolute; bottom: 7mm; left: 15mm; right: 15mm; display: flex; justify-content: space-between; font-size: 6.8pt; color: #8a5a50; border-top: 2px solid #7d1a12; padding-top: 1.5mm }
.cont { text-align: right; font-size: 8pt; color: #7d1a12; margin-top: 4mm; font-style: italic }
`

const cgvText = {
  nl: "De garantie dekt uitsluitend fabricagefouten aan onderdelen bij normaal gebruik. Uitgesloten zijn kalkschade zonder waterontharder in hardwatergebieden, rookgasafvoeren die niet conform NBN D 51-003 zijn en slijtdelen (ontstekingselektrode, dichtingen). De verlengde garantie op de warmtewisselaar vereist jaarlijks onderhoud met verbrandingsanalyse. Arbeid wordt vergoed volgens het forfaitaire uurtarief. Vervangen onderdelen blijven eigendom van de fabrikant.",
  fr: "La garantie couvre uniquement les défauts de fabrication des pièces dans le cadre d'une utilisation normale. Sont exclus : les dégâts dus au calcaire sans adoucisseur en zone d'eau dure, les conduits de fumée non conformes à la NBN D 51-003 et les pièces d'usure (électrode d'allumage, joints). L'extension de garantie de l'échangeur requiert un entretien annuel avec analyse de combustion. La main-d'œuvre est remboursée au taux horaire forfaitaire. Les pièces remplacées restent la propriété du fabricant.",
  en: "The warranty only covers manufacturing defects in parts under normal use. Excluded are limescale damage without a water softener in hard-water areas, flue installations not compliant with NBN D 51-003 and wear parts (ignition electrode, gaskets). The extended heat exchanger warranty requires annual maintenance with a combustion analysis. Labour is reimbursed at the flat hourly rate. Replaced parts remain the property of the manufacturer."
} as const

export const ardenneForm = (doc: ClaimDoc): Rendered => {
  const t = doc.t
  const x = doc.values
  const twoPages = doc.scenario.pages === 2
  const pages = twoPages ? 2 : 1
  const line = (label: string, value: string, style = "") =>
    `<div class="line"${style ? ` style="${style}"` : ""}><span class="lab">${label} :</span><span class="fill">${value}</span></div>`
  const head = (
    boxed: boolean
  ) => `<div class="at-head">${logos.ardenne}<div>${v(boxed ? "brand" : [], x.brand, "at-word")}<div class="at-base">Rue de l'Ourthe 40 · 4020 Liège (${fictional[t]})</div></div>
    <div class="at-ref">Réf. / Ref.<b>AT-DG 11/2026</b></div></div>`
  const foot = (n: number) =>
    `<div class="at-foot"><span>Ardenne Thermique SA · service.garantie@ardenne-thermique.example</span><span>${L.page[t]} ${n}/${pages}</span></div>`

  const sectionsAD = `
  <h3><span class="k">A</span>${L.installer[t]}</h3>
  <div class="row">${line(L.company[t], v(installerFields, x.submitterCompany))}${line(L.vat[t], v("installerVat", x.installerVat), "flex:0.75")}</div>
  <div class="row">${line(L.contactPerson[t], v("submitterName", x.submitterName))}${line(L.phone[t], v("submitterPhone", x.submitterPhone), "flex:0.75")}</div>
  <div class="row">${line(L.email[t], v("submitterEmail", x.submitterEmail))}</div>
  <h3><span class="k">B</span>${L.site[t]}</h3>
  <div class="row">${line(L.customer[t], v([], doc.customer.name))}</div>
  <div class="row">${line(L.address[t], v("siteAddress", x.siteAddress))}</div>
  <h3><span class="k">C</span>${L.appliance[t]}</h3>
  <div class="row">${line(L.model[t], v("model", x.model))}${line(L.serial[t], v("serialNumber", doc.serialPrinted))}</div>
  <div class="row">${line(L.installDate[t], v("installDate", d(doc, x.installDate)), "flex:0.6")}<div style="flex:1"></div></div>
  <h3><span class="k">D</span>${L.fault[t]}</h3>
  <div class="row">${line(L.failureDate[t], v("failureDate", d(doc, x.failureDate)))}${line(L.errorCode[t], v("errorCode", x.errorCode))}</div>
  <div class="descbox"><span style="font-size:7.5pt;color:#8a5a50">${L.description[t]} :</span><br>${v("faultDescription", x.faultDescription)}</div>`

  const sectionE = `
  <h3><span class="k">E</span>${L.partsLabour[t]}</h3>
  <table class="at-parts"><tr><th>#</th><th>${L.partNo[t]}</th><th>${L.partDescription[t]}</th><th class="num">${L.amountExVat[t]}</th></tr>
    ${partRows(doc, twoPages ? 5 : 3, "4")}
  </table>
  <div class="at-sum"><table>
    <tr><td>${L.labourHours[t]} (${L.rate[t]} ${formatEur(LABOUR_RATE, t)}/${L.hoursUnit[t]})</td><td class="num">${v("labourHours", hoursText(doc))} ${L.hoursUnit[t]}</td></tr>
    <tr><td>${L.invoiceNo[t]}</td><td class="num">${v("invoiceNumber", x.invoiceNumber)}</td></tr>
    <tr class="tot"><td>${L.total[t]}</td><td class="num">${v("totalAmount", totalText(doc))}</td></tr>
  </table></div>
  <p class="at-decl">${L.declaration[t]}</p>
  <div class="at-sign">
    <div class="box">${L.place[t]}, ${L.date[t].toLowerCase()} :<br><br>${v([], `${doc.installerAddress.postalCity.replace(/^\d+ /, "")}, ${formatDate(doc.writtenDate, doc.lang)}`)}</div>
    <div class="box">${L.signature[t]} :${signatureSvg(doc.seed)}</div>
  </div>`

  const title = `<div class="at-title">${L.atTitle[t]}</div><div class="at-sub">${L.atSubtitle[t]}</div>`
  const body = twoPages
    ? `<div class="page at">${head(true)}${title}${sectionsAD}<div class="cont">${L.continued[t]} →</div>${foot(1)}</div>
       <div class="page at">${head(false)}${sectionE}<div class="cgv"><h4>Conditions de garantie / Garantievoorwaarden</h4>${cgvText[t]}</div>${foot(2)}</div>`
    : `<div class="page at">${head(true)}${title}${sectionsAD}${sectionE}${foot(1)}</div>`
  return { body, css: atCss }
}

// ── Generic Calora installer form ───────────────────────────────────────────

const genCss = `
.gen { padding: 12mm 14mm 10mm }
.gen-head { display: flex; gap: 4mm; align-items: center; background: #eef5ef; border-left: 6px solid #2f6b3a; padding: 3mm 4mm }
.gen-head .co { font-weight: 700; font-size: 15pt; color: #2f6b3a; line-height: 1.05 }
.gen-head .ti { font-size: 12.5pt; font-weight: 600 }
.gen-head .sub { font-size: 7.5pt; color: #555 }
.gen-meta { display: flex; justify-content: space-between; font-size: 7.5pt; color: #666; margin: 2mm 0 1mm }
table.gf { width: 100%; border-collapse: collapse; margin-top: 2.5mm; font-size: 9.5pt }
table.gf caption { text-align: left; font-weight: 700; font-size: 8.5pt; color: #2f6b3a; text-transform: uppercase; letter-spacing: 0.6px; padding-bottom: 1mm }
table.gf th { width: 36mm; background: #f1f3f1; font-weight: 500; font-size: 8pt; color: #333; text-align: left; border: 1px solid #b9c7bb; padding: 1.4mm 2mm; vertical-align: top }
table.gf td { border: 1px solid #b9c7bb; padding: 1.4mm 2mm; height: 7.8mm }
table.gf td.desc { height: 17mm; vertical-align: top }
table.gp { width: 100%; border-collapse: collapse; font-size: 9.5pt; margin-top: 2.5mm }
table.gp caption { text-align: left; font-weight: 700; font-size: 8.5pt; color: #2f6b3a; text-transform: uppercase; letter-spacing: 0.6px; padding-bottom: 1mm }
table.gp th { background: #2f6b3a; color: #fff; font-weight: 500; font-size: 7.5pt; padding: 1.3mm 2mm; text-align: left }
table.gp td { border: 1px solid #b9c7bb; padding: 1.4mm 2mm; height: 7.8mm }
table.gp td.c { width: 8mm; color: #999; font-size: 8pt }
table.gp td.num, table.gp th.num { text-align: right; width: 34mm }
table.gp td:nth-child(2) { width: 40mm }
table.gp tr.sum td { border: none; text-align: right; font-size: 9pt; height: 7mm }
table.gp tr.sum td.num { border: 1px solid #b9c7bb }
table.gp tr.tot td.num { font-weight: 700; background: #eef5ef; border: 1.5px solid #2f6b3a }
.notes { border: 1px solid #b9c7bb; min-height: 30mm; margin-top: 2.5mm; padding: 2mm; font-size: 8pt; color: #666; background: repeating-linear-gradient(#fff 0 6.5mm, #dde5de 6.5mm calc(6.5mm + 1px)) }
.gen-sign { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; margin-top: 3mm }
.gen-sign div { border-bottom: 1px solid #333; min-height: 16mm; position: relative; font-size: 7.5pt; color: #555 }
.gen-decl { font-size: 7.3pt; color: #555; margin-top: 3mm }
.gen-foot { position: absolute; bottom: 7mm; left: 14mm; right: 14mm; font-size: 6.8pt; color: #667; display: flex; justify-content: space-between; border-top: 1px solid #b9c7bb; padding-top: 1.5mm }
`

export const genericForm = (doc: ClaimDoc): Rendered => {
  const t = doc.t
  const x = doc.values
  const twoPages = doc.scenario.pages === 2
  const pages = twoPages ? 2 : 1
  const head = `<div class="gen-head">${logos.calora}<div><div class="co">Calora Services</div><div class="ti">${L.genericTitle[t]}</div><div class="sub">${L.genericSubtitle[t]}</div></div></div>`
  const foot = (n: number) =>
    `<div class="gen-foot"><span>Calora Services · Ringlaan 42 · 9050 Gentbrugge (${fictional[t]}) · garantie@calora.example · 078 15 99 99</span><span>${L.page[t]} ${n}/${pages} · CS-F12</span></div>`
  const tr = (label: string, value: string, cls = "") =>
    `<tr><th>${label}</th><td${cls ? ` class="${cls}"` : ""}>${value}</td></tr>`

  const main = `
  <table class="gf"><caption>${L.installer[t]}</caption>
    ${tr(L.company[t], v(installerFields, x.submitterCompany))}
    ${tr(L.vat[t], v("installerVat", x.installerVat))}
    ${tr(L.contactPerson[t], v("submitterName", x.submitterName))}
    ${tr(`${L.email[t]} / ${L.phone[t]}`, `${v("submitterEmail", x.submitterEmail)}&nbsp;&nbsp;&nbsp;&nbsp;${v("submitterPhone", x.submitterPhone)}`)}
  </table>
  <table class="gf"><caption>${L.site[t]}</caption>
    ${tr(L.customer[t], v([], doc.customer.name))}
    ${tr(L.address[t], v("siteAddress", x.siteAddress))}
  </table>
  <table class="gf"><caption>${L.appliance[t]}</caption>
    ${tr(L.brand[t], v("brand", x.brand))}
    ${tr(L.model[t], v("model", x.model))}
    ${tr(L.serial[t], v("serialNumber", doc.serialPrinted))}
    ${tr(L.installDate[t], v("installDate", d(doc, x.installDate)))}
  </table>
  <table class="gf"><caption>${L.fault[t]}</caption>
    ${tr(L.failureDate[t], v("failureDate", d(doc, x.failureDate)))}
    ${tr(L.errorCode[t], v("errorCode", x.errorCode))}
    ${tr(L.description[t], v("faultDescription", x.faultDescription), "desc")}
  </table>`

  const partsTable = `
  <table class="gp"><caption>${L.partsLabour[t]}</caption>
    <tr><th>#</th><th>${L.partNo[t]}</th><th>${L.partDescription[t]}</th><th class="num">${L.amountExVat[t]}</th></tr>
    ${partRows(doc, twoPages ? 6 : 3, "4")}
    <tr class="sum"><td colspan="3">${L.labourHours[t]}: ${v("labourHours", hoursText(doc))} ${L.hoursUnit[t]} × ${formatEur(LABOUR_RATE, t)}</td><td class="num">${esc(formatEur(doc.labourAmount, doc.lang))}</td></tr>
    <tr class="sum tot"><td colspan="3"><b>${L.total[t]}</b></td><td class="num">${v("totalAmount", totalText(doc))}</td></tr>
    <tr class="sum"><td colspan="3">${L.invoiceNo[t]}</td><td class="num">${v("invoiceNumber", x.invoiceNumber)}</td></tr>
  </table>`

  const sign = `
  <p class="gen-decl">${L.declaration[t]}</p>
  <div class="gen-sign"><div>${L.place[t]} / ${L.date[t]}<br>${v([], `${doc.installerAddress.postalCity.replace(/^\d+ /, "")}, ${formatDate(doc.writtenDate, doc.lang)}`)}</div><div>${L.signature[t]}${signatureSvg(doc.seed)}</div></div>`

  const meta = `<div class="gen-meta"><span>${L.attachments[t]}: ${checkboxes(L.attachmentsList[t])}</span><span>CS-F12 rev. 4</span></div>`
  const body = twoPages
    ? `<div class="page gen">${head}${meta}${main}<div class="cont" style="text-align:right;font-size:8pt;color:#2f6b3a;margin-top:4mm">${L.continued[t]} →</div>${foot(1)}</div>
       <div class="page gen">${head}${partsTable}<table class="gf"><caption>${L.workNotes[t]}</caption></table><div class="notes"></div>${sign}${foot(2)}</div>`
    : `<div class="page gen">${head}${meta}${main}${partsTable}${sign}${foot(1)}</div>`
  return { body, css: genCss }
}
