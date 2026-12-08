/** Free-form claim letters: installer letters on letterhead and customer letters (typed or handwritten). */
import type { BrandId } from "@claim-intake/domain/Catalog"
import type { Language } from "@claim-intake/domain/Registry"
import type { ClaimDoc } from "./content.ts"
import type { Rendered } from "./forms.ts"
import { esc, signatureSvg, v } from "./html.ts"
import { formatDate, formatEur, formatHours, type Texts } from "./i18n.ts"

/** A multi-line value (an address block) measured as one box. */
export const vLines = (fields: string | ReadonlyArray<string>, lines: ReadonlyArray<string>): string => {
  const list = typeof fields === "string" ? [fields] : fields
  return `<span class="v block" data-f="${list.join(" ")}">${lines.map(esc).join("<br>")}</span>`
}

export const productNoun: Record<BrandId, Texts> = {
  noordwind: { nl: "warmtepomp", fr: "pompe à chaleur", en: "heat pump" },
  ardenne_thermique: { nl: "condensatieketel", fr: "chaudière", en: "boiler" },
  polderlucht: { nl: "ventilatie-unit", fr: "groupe de ventilation", en: "ventilation unit" }
}

export const caloraAddress: Record<Language, ReadonlyArray<string>> = {
  nl: ["Calora Services", "Dienst Garanties", "Ringlaan 42", "9050 Gentbrugge"],
  fr: ["Calora Services", "Service Garanties", "Ringlaan 42", "9050 Gentbrugge"],
  en: ["Calora Services", "Warranty Department", "Ringlaan 42", "9050 Gentbrugge"]
}

const letterCss = `
.letter { padding: 16mm 20mm 14mm 22mm; font-size: 10.5pt; line-height: 1.45 }
.lh { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #34495e; padding-bottom: 3mm; margin-bottom: 8mm }
.lh .co { font-size: 17pt; font-weight: 700; color: #34495e; letter-spacing: 0.3px }
.lh .co-sub { font-size: 8pt; color: #666 }
.lh .contact { text-align: right; font-size: 8.3pt; color: #333; line-height: 1.45 }
.addr { display: flex; justify-content: space-between; margin-bottom: 9mm }
.addr .to { margin-left: auto; width: 70mm; line-height: 1.4 }
.from { line-height: 1.4 }
.block { display: inline-block }
.letter .v, .hwletter .v { white-space: nowrap }
.letter .v.para, .hwletter .v.para { display: block; white-space: normal; margin-top: 0.5mm }
.place { text-align: right; margin-bottom: 6mm }
.subject { font-weight: 700; margin-bottom: 5mm }
.letter p { margin: 0 0 3.2mm; text-align: left }
table.lp { border-collapse: collapse; margin: 1mm 0 4mm 6mm; font-size: 10pt }
table.lp td { padding: 0.6mm 4mm 0.6mm 0 }
table.lp td.num { text-align: right; padding-right: 0 }
table.lp tr.tot td { border-top: 1px solid #333; font-weight: 700; padding-top: 1mm }
.sigblock { margin-top: 5mm; position: relative; min-height: 26mm }
.sigblock .sig { position: absolute; left: -2mm; top: 4mm }
.sigblock .name { position: absolute; top: 18mm }
.lfoot { position: absolute; bottom: 9mm; left: 22mm; right: 20mm; font-size: 7.5pt; color: #777; border-top: 1px solid #ccc; padding-top: 1.5mm; display: flex; justify-content: space-between }
table.annex { width: 100%; border-collapse: collapse; font-size: 10pt; margin-top: 4mm }
table.annex th { text-align: left; border-bottom: 1.5px solid #34495e; padding: 1.5mm 2mm; font-size: 8.5pt; color: #34495e }
table.annex td { border-bottom: 1px solid #ddd; padding: 1.8mm 2mm }
table.annex td.num, table.annex th.num { text-align: right }
table.annex tr.tot td { font-weight: 700; border-top: 1.5px solid #34495e; border-bottom: none }
.hwletter { font-family: "Kalam", cursive; color: #1d3a8f; font-size: 12pt; line-height: 8mm; padding: 12mm 16mm 10mm 24mm;
  background: repeating-linear-gradient(#fdfdf8 0 calc(8mm - 1px), #b9cbe6 calc(8mm - 1px) 8mm); background-position: 0 4mm }
.hwletter .addr { margin-bottom: 2mm }
.hwletter .place, .hwletter .subject { margin-bottom: 2mm }
.hwletter .sigblock { margin-top: 2mm }
.hwletter::before { content: ""; position: absolute; left: 19mm; top: 0; bottom: 0; border-left: 1.5px solid #e7a3a3 }
.hwletter .v { font-size: 1em; line-height: inherit }
.hwletter p { margin: 0 }
.hwletter .from, .hwletter .to { line-height: 8mm }
.hwletter table.lp { font-size: 12pt; margin: 0 0 0 6mm }
.hwletter table.lp td { padding: 0 4mm 0 0; height: 8mm }
`

const labourWord = { nl: "uur", fr: "heure(s)", en: "hour(s)" } as const

const partsTable = (doc: ClaimDoc, withTotal: boolean): string => {
  const lang = doc.lang
  const x = doc.values
  const rows = x.parts
    .map(
      (p, i) =>
        `<tr><td>${v(`parts.${i}.partNumber`, p.partNumber)}</td><td>${v(`parts.${i}.description`, p.description)}</td><td class="num">${v(`parts.${i}.amount`, p.amount === null ? null : formatEur(p.amount, lang))}</td></tr>`
    )
    .join("")
  const labour = { nl: "Arbeid", fr: "Main-d'œuvre", en: "Labour" }[lang]
  const total = { nl: "Totaal excl. btw", fr: "Total HTVA", en: "Total excl. VAT" }[lang]
  return `<table class="lp">${rows}
    <tr><td>${labour}</td><td>${v("labourHours", formatHours(x.labourHours ?? 0, lang))} ${labourWord[lang]} × ${formatEur(68, lang)}</td><td class="num">${esc(formatEur(doc.labourAmount, lang))}</td></tr>
    ${withTotal ? `<tr class="tot"><td></td><td>${total}</td><td class="num">${v("totalAmount", formatEur(x.totalAmount ?? 0, lang))}</td></tr>` : ""}
  </table>`
}

const date = (doc: ClaimDoc, iso: string | null) => (iso === null ? null : formatDate(iso, doc.lang, "long"))

/** Body paragraphs for an installer letter. */
const installerBody = (doc: ClaimDoc, annex: boolean): string => {
  const x = doc.values
  const lang = doc.lang
  const noun = productNoun[doc.brand.id][lang]
  const fem = doc.brand.id !== "polderlucht"
  const brand = v("brand", x.brand)
  const model = v("model", x.model)
  const serial = v("serialNumber", doc.serialPrinted)
  const parts = annex ? "" : partsTable(doc, true)
  const inv = v("invoiceNumber", x.invoiceNumber)
  switch (lang) {
    case "nl":
      return `<p>Geachte heer, mevrouw,</p>
<p>Op ${v("failureDate", date(doc, x.failureDate))} werden wij opgeroepen door onze klant ${esc(doc.customer.name)}, ${v("siteAddress", x.siteAddress)}, voor een storing aan een ${brand} ${noun} van het type ${model} (serienummer ${serial}), door ons geplaatst op ${v("installDate", date(doc, x.installDate))}. Het toestel gaf foutcode ${v("errorCode", x.errorCode)}.</p>
<p>Vaststelling ter plaatse: ${v("faultDescription", x.faultDescription, "para")}</p>
<p>${annex ? "Wij vragen de tussenkomst onder garantie voor de onderdelen en arbeid zoals gedetailleerd in de bijlage (pagina 2)." : "Wij vragen de tussenkomst onder garantie voor de volgende onderdelen en arbeid:"}</p>${parts}
<p>Onze factuur ${inv} gaat als bijlage. Alvast bedankt voor een snelle behandeling.</p>
<p>Met vriendelijke groeten,</p>`
    case "fr":
      return `<p>Madame, Monsieur,</p>
<p>Le ${v("failureDate", date(doc, x.failureDate))}, nous sommes intervenus chez notre client ${esc(doc.customer.name)}, ${v("siteAddress", x.siteAddress)}, pour une panne sur ${fem ? "une" : "un"} ${noun} ${brand} modèle ${model} (n° de série ${serial}), installé${fem ? "e" : ""} par nos soins le ${v("installDate", date(doc, x.installDate))}. L'appareil affichait le code ${v("errorCode", x.errorCode)}.</p>
<p>Constat sur place : ${v("faultDescription", x.faultDescription, "para")}</p>
<p>${annex ? "Nous sollicitons la prise en charge sous garantie des pièces et de la main-d'œuvre détaillées en annexe (page 2)." : "Nous sollicitons la prise en charge sous garantie des pièces et de la main-d'œuvre suivantes :"}</p>${parts}
<p>Vous trouverez notre facture ${inv} en annexe. Nous vous remercions d'avance pour le traitement rapide de ce dossier.</p>
<p>Veuillez agréer, Madame, Monsieur, nos salutations distinguées.</p>`
    case "en":
      return `<p>Dear Sir or Madam,</p>
<p>On ${v("failureDate", date(doc, x.failureDate))} we were called out by our customer ${esc(doc.customer.name)}, ${v("siteAddress", x.siteAddress)}, for a fault on a ${brand} ${noun}, model ${model} (serial number ${serial}), which we installed on ${v("installDate", date(doc, x.installDate))}. The unit showed error code ${v("errorCode", x.errorCode)}.</p>
<p>Findings on site: ${v("faultDescription", x.faultDescription, "para")}</p>
<p>${annex ? "We request warranty cover for the parts and labour detailed in the attachment (page 2)." : "We request warranty cover for the following parts and labour:"}</p>${parts}
<p>Our invoice ${inv} is attached. Thank you in advance for handling this quickly.</p>
<p>Kind regards,</p>`
  }
}

/** Body paragraphs for a customer letter. */
const customerBody = (doc: ClaimDoc): string => {
  const x = doc.values
  const lang = doc.lang
  const noun = productNoun[doc.brand.id][lang]
  const fem = doc.brand.id !== "polderlucht"
  const brand = v("brand", x.brand)
  const model = v("model", x.model)
  const serial = v("serialNumber", doc.serialPrinted)
  const installer = v("installerName", x.installerName)
  const total = v("totalAmount", formatEur(x.totalAmount ?? 0, lang))
  const inv = v("invoiceNumber", x.invoiceNumber)
  switch (lang) {
    case "nl":
      return `<p>Beste,</p>
<p>Onze ${brand} ${noun} (model ${model}, serienummer ${serial}) werd geplaatst op ${v("installDate", date(doc, x.installDate))}. Sinds ${v("failureDate", date(doc, x.failureDate))} werkt het toestel niet meer en toont het foutcode ${v("errorCode", x.errorCode)}.</p>
<p>${x.installerName ? `Onze installateur ${installer} is langsgekomen en stelde vast:` : "Een technicus is langsgekomen en stelde vast:"} ${v("faultDescription", x.faultDescription, "para")}</p>
<p>Hij heeft het volgende vervangen en aangerekend:</p>${partsTable(doc, false)}
<p>In totaal ${total} excl. btw (factuur ${inv}, zie bijlage). Valt dit onder de garantie? Alvast bedankt.</p>
<p>Met vriendelijke groet,</p>`
    case "fr":
      return `<p>Madame, Monsieur,</p>
<p>Notre ${noun} ${brand} (modèle ${model}, n° de série ${serial}) a été installé${fem ? "e" : ""} le ${v("installDate", date(doc, x.installDate))}. Depuis le ${v("failureDate", date(doc, x.failureDate))}, ${fem ? "elle" : "il"} ne fonctionne plus et affiche le code ${v("errorCode", x.errorCode)}.</p>
<p>${x.installerName ? `Notre installateur, ${installer}, est passé et a constaté :` : "Un technicien est passé et a constaté :"} ${v("faultDescription", x.faultDescription, "para")}</p>
<p>Il a remplacé et facturé :</p>${partsTable(doc, false)}
<p>Soit un total de ${total} HTVA (facture ${inv}, en annexe). Pouvez-vous me confirmer la prise en charge sous garantie ?</p>
<p>Avec mes salutations distinguées,</p>`
    case "en":
      return `<p>Dear Calora team,</p>
<p>Our ${brand} ${noun} (model ${model}, serial number ${serial}) was installed on ${v("installDate", date(doc, x.installDate))}. Since ${v("failureDate", date(doc, x.failureDate))} it has stopped working and shows error code ${v("errorCode", x.errorCode)}.</p>
<p>${x.installerName ? `Our installer, ${installer}, came round and found:` : "A technician came round and found:"} ${v("faultDescription", x.faultDescription, "para")}</p>
<p>The following was replaced and invoiced:</p>${partsTable(doc, false)}
<p>That comes to ${total} excl. VAT in total (invoice ${inv}, attached). Could you let me know whether this is covered by the warranty?</p>
<p>Best regards,</p>`
  }
}

const subjects = {
  installer: {
    nl: "Betreft: garantieaanvraag",
    fr: "Objet : demande de prise en charge sous garantie",
    en: "Re: warranty claim"
  },
  customer: {
    nl: "Betreft: defect toestel – garantie",
    fr: "Objet : panne de mon appareil – garantie",
    en: "Re: broken appliance – warranty"
  }
} as const

const annexTitle: Texts = {
  nl: "Bijlage – detail onderdelen en arbeid",
  fr: "Annexe – détail des pièces et de la main-d'œuvre",
  en: "Attachment – parts and labour detail"
}

const fictional = { nl: "fictief", fr: "fictif", en: "fictional" } as const

export const claimLetter = (doc: ClaimDoc): Rendered => {
  const x = doc.values
  const lang = doc.lang
  const t = doc.t
  const handwritten = doc.scenario.handwritten === true
  const city = doc.siteAddress.postalCity.replace(/^\d+ /, "")
  const to = `<div class="to">${caloraAddress[lang].map(esc).join("<br>")}</div>`

  if (doc.scenario.submitter === "installer") {
    const annex = doc.scenario.pages === 2
    // The letterhead repeats on page 2; only page 1 carries the boxes.
    const letterhead = (boxed: boolean) => {
      const f = (fields: string | ReadonlyArray<string>) => (boxed ? fields : [])
      return `<div class="lh"><div><div class="co">${v(f(["submitterCompany", "installerName"]), x.submitterCompany)}</div>
      <div class="co-sub">${esc(doc.installerAddress.street)} · ${esc(doc.installerAddress.postalCity)}</div></div>
      <div class="contact">${v(f("submitterPhone"), x.submitterPhone)}<br>${v(f("submitterEmail"), x.submitterEmail)}<br>${t === "nl" ? "Btw" : t === "fr" ? "TVA" : "VAT"} ${v(f("installerVat"), x.installerVat)}</div></div>`
    }
    const header = letterhead(true)
    const instCity = doc.installerAddress.postalCity.replace(/^\d+ /, "")
    const page1 = `<div class="page letter">${header}
      <div class="addr">${to}</div>
      <div class="place">${esc(instCity)}, ${esc(formatDate(doc.writtenDate, lang, "long"))}</div>
      <div class="subject">${subjects.installer[lang]} – ${esc(doc.customer.name)}</div>
      ${installerBody(doc, annex)}
      <div class="sigblock">${signatureSvg(doc.seed)}<div class="name">${v("submitterName", x.submitterName)}</div></div>
      <div class="lfoot"><span>${esc(x.submitterCompany ?? "")} (${fictional[lang]})</span><span>${annex ? "1/2" : ""}</span></div></div>`
    if (!annex) return { body: page1, css: letterCss }
    const labour = { nl: "Arbeid", fr: "Main-d'œuvre", en: "Labour" }[lang]
    const totalLabel = { nl: "Totaal excl. btw", fr: "Total HTVA", en: "Total excl. VAT" }[lang]
    const rows = x.parts
      .map(
        (p, i) =>
          `<tr><td>${v(`parts.${i}.partNumber`, p.partNumber)}</td><td>${v(`parts.${i}.description`, p.description)}</td><td class="num">${v(`parts.${i}.amount`, p.amount === null ? null : formatEur(p.amount, lang))}</td></tr>`
      )
      .join("")
    const page2 = `<div class="page letter">${letterhead(false)}
      <div class="subject">${annexTitle[lang]}</div>
      <table class="annex"><tr><th>${{ nl: "Artikel", fr: "Référence", en: "Part" }[lang]}</th><th>${{ nl: "Omschrijving", fr: "Désignation", en: "Description" }[lang]}</th><th class="num">${{ nl: "Bedrag", fr: "Montant", en: "Amount" }[lang]}</th></tr>
        ${rows}
        <tr><td>${labour}</td><td>${v("labourHours", formatHours(x.labourHours ?? 0, lang))} ${labourWord[lang]} × ${formatEur(68, lang)}</td><td class="num">${esc(formatEur(doc.labourAmount, lang))}</td></tr>
        <tr class="tot"><td></td><td>${totalLabel}</td><td class="num">${v("totalAmount", formatEur(x.totalAmount ?? 0, lang))}</td></tr>
      </table>
      <div class="lfoot"><span>${esc(x.submitterCompany ?? "")} (${fictional[lang]})</span><span>2/2</span></div></div>`
    return { body: page1 + page2, css: letterCss }
  }

  const from = `<div class="from">${v("submitterName", x.submitterName)}<br>${vLines("siteAddress", [doc.siteAddress.street, doc.siteAddress.postalCity])}<br>${v("submitterPhone", x.submitterPhone)}<br>${v("submitterEmail", x.submitterEmail)}</div>`
  const cls = handwritten ? "page hwletter" : "page letter"
  const body = `<div class="${cls}">
    <div class="addr">${from}</div>
    <div class="addr">${to}</div>
    <div class="place">${esc(city)}, ${esc(formatDate(doc.writtenDate, lang, "long"))}</div>
    <div class="subject">${subjects.customer[lang]}</div>
    ${customerBody(doc)}
    <div class="sigblock">${signatureSvg(doc.seed)}<div class="name">${esc(doc.customer.name)}</div></div>
  </div>`
  return { body, css: letterCss }
}
