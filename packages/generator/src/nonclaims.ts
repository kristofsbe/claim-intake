/** Documents that land in the claims inbox but are not claims. */
import type { Catalog } from "@claim-intake/domain/Catalog"
import { modelByCode } from "./catalog.ts"
import { installerAddress } from "./content.ts"
import { addDays } from "./dates.ts"
import type { Rendered } from "./forms.ts"
import { esc, logos, signatureSvg } from "./html.ts"
import { formatDate, formatEur } from "./i18n.ts"
import { caloraAddress, productNoun } from "./letters.ts"
import type { NonClaimBinding } from "./registry.ts"
import { hashSeed, makeRng } from "./rng.ts"
import type { NonClaimScenario } from "./scenarios.ts"

export interface NonClaimRendered extends Rendered {
  readonly size?: { readonly widthMm: number; readonly heightMm: number }
}

const invoiceCss = `
.inv { padding: 15mm 18mm 14mm; font-size: 9.5pt }
.inv-head { display: flex; justify-content: space-between; align-items: flex-start }
.inv-head .co { display: flex; gap: 3mm; align-items: center; font-size: 15pt; font-weight: 700; color: #2f6b3a }
.inv-head .co.td { color: #1f4e79 }
.inv-head .meta { text-align: right; font-size: 8.5pt; line-height: 1.5; color: #333 }
.inv h1 { font-size: 20pt; margin: 8mm 0 4mm; letter-spacing: 1px; font-weight: 600 }
.inv-parties { display: flex; justify-content: space-between; margin-bottom: 7mm; line-height: 1.45 }
.inv-parties .lbl { font-size: 7.5pt; color: #777; text-transform: uppercase }
table.il { width: 100%; border-collapse: collapse; font-size: 9.5pt }
table.il th { text-align: left; border-bottom: 1.5px solid #333; padding: 1.5mm 2mm; font-size: 8pt }
table.il td { border-bottom: 1px solid #e3e3e3; padding: 2mm }
table.il .num { text-align: right }
.totals { margin-left: auto; width: 80mm; margin-top: 4mm; font-size: 9.5pt }
.totals div { display: flex; justify-content: space-between; padding: 1mm 2mm }
.totals .grand { font-weight: 700; border-top: 1.5px solid #333; font-size: 11pt; background: #f4f4f4 }
.pay { margin-top: 10mm; font-size: 8.5pt; color: #444; line-height: 1.5; border: 1px solid #ddd; padding: 3mm }
.inv-foot { position: absolute; bottom: 9mm; left: 18mm; right: 18mm; font-size: 7pt; color: #888; text-align: center; border-top: 1px solid #ddd; padding-top: 1.5mm }
`

const maintenanceInvoice = (s: NonClaimScenario, b: NonClaimBinding, catalog: Catalog): NonClaimRendered => {
  const rng = makeRng(hashSeed(s.id))
  const model = modelByCode(catalog, b.asset.model)
  const date = addDays(s.receivedDate, -rng.int(3, 8))
  const visit = addDays(date, -rng.int(2, 9))
  const lines: ReadonlyArray<readonly [string, number]> = [
    [`Jaarlijks onderhoud ${model.name} – serienr. ${b.asset.serial}`, 165],
    ["Controle werkdruk en filter, rookgas-/koelmiddelcontrole", 0],
    ["Verplaatsingskosten", 35]
  ]
  const sub = lines.reduce((a, [, n]) => a + n, 0)
  const vat = Math.round(sub * 0.06 * 100) / 100
  const body = `<div class="page inv">
  <div class="inv-head"><div class="co">${logos.calora}<div>Calora Services<div style="font-size:8pt;font-weight:400;color:#555">Onderhoud &amp; herstelling warmtepompen en ketels</div></div></div>
    <div class="meta">Ringlaan 42 · 9050 Gentbrugge (fictief)<br>BTW BE0000.000.097 (fictief)<br>facturatie@calora.example · 078 15 99 99</div></div>
  <h1>FACTUUR</h1>
  <div class="inv-parties"><div><div class="lbl">Klant</div>${esc(b.customer.name)}<br>${esc(b.site.street)}<br>${esc(b.site.postal_code)} ${esc(b.site.city)}</div>
    <div style="text-align:right"><div class="lbl">Gegevens</div>Factuurnr. VF-${date.slice(0, 4)}-${String(rng.int(1000, 9999))}<br>Factuurdatum ${formatDate(date, "nl")}<br>Datum bezoek ${formatDate(visit, "nl")}<br>Klantnr. ${esc(b.customer.id)}</div></div>
  <table class="il"><tr><th>Omschrijving</th><th class="num">Aantal</th><th class="num">Bedrag</th></tr>
    ${lines.map(([d, n]) => `<tr><td>${esc(d)}</td><td class="num">1</td><td class="num">${n === 0 ? "inbegrepen" : formatEur(n, "nl")}</td></tr>`).join("")}
  </table>
  <div class="totals"><div><span>Subtotaal excl. btw</span><span>${formatEur(sub, "nl")}</span></div><div><span>Btw 6 %</span><span>${formatEur(vat, "nl")}</span></div><div class="grand"><span>Te betalen</span><span>${formatEur(sub + vat, "nl")}</span></div></div>
  <div class="pay">Gelieve te betalen binnen 30 dagen op rekening BE12 3456 7890 1234 (fictief) met vermelding van het factuurnummer.<br>Het verlaagd btw-tarief van 6 % is van toepassing op woningen ouder dan 10 jaar.</div>
  <div class="inv-foot">Calora Services · algemene voorwaarden op calora.example/voorwaarden · alle gegevens zijn fictief</div>
</div>`
  return { body, css: invoiceCss }
}

const wholesalerInvoice = (s: NonClaimScenario, b: NonClaimBinding, catalog: Catalog): NonClaimRendered => {
  const rng = makeRng(hashSeed(s.id))
  const date = addDays(s.receivedDate, -rng.int(2, 6))
  const addr = installerAddress(b.installer)
  const items = ["AT-P-GASV", "AT-P-IGN", "AT-P-PUMP", "AT-P-FAN"].map((pn) => {
    const part = catalog.parts.find((p) => p.part_number === pn)
    const qty = pn === "AT-P-IGN" ? 4 : rng.int(1, 2)
    const unit = Math.round((part?.max_amount ?? 100) * rng.float(0.62, 0.78) * 100) / 100
    return { pn, desc: part?.description ?? pn, qty, unit }
  })
  const fr: Record<string, string> = {
    "AT-P-GASV": "Vanne gaz (Ardenne Thermique)",
    "AT-P-IGN": "Électrode d'allumage",
    "AT-P-PUMP": "Circulateur chaudière",
    "AT-P-FAN": "Ventilateur de combustion"
  }
  const sub = Math.round(items.reduce((a, i) => a + i.qty * i.unit, 0) * 100) / 100
  const vat = Math.round(sub * 0.21 * 100) / 100
  const body = `<div class="page inv">
  <div class="inv-head"><div class="co td"><svg width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" rx="4" fill="#1f4e79"/><text x="20" y="27" font-size="17" text-anchor="middle" fill="#fff" font-family="Plex" font-weight="700">TD</text></svg><div>Thermo-Distri SRL<div style="font-size:8pt;font-weight:400;color:#555">Grossiste en chauffage et sanitaire</div></div></div>
    <div class="meta">Chaussée de Mons 512 · 1070 Anderlecht (fictif)<br>TVA BE0000.000.194 (fictif)<br>compta@thermo-distri.example</div></div>
  <h1>FACTURE</h1>
  <div class="inv-parties"><div><div class="lbl">Client</div>${esc(b.installer.company)}<br>${esc(addr.street)}<br>${esc(addr.postalCity)}<br>TVA ${esc(b.installer.vat)}</div>
    <div style="text-align:right"><div class="lbl">Références</div>Facture n° TD-${date.slice(2, 4)}-${String(rng.int(10000, 99999))}<br>Date ${formatDate(date, "fr")}<br>Bon de commande ${String(rng.int(4000, 4999))}/${b.installer.id}<br>Échéance ${formatDate(addDays(date, 30), "fr")}</div></div>
  <table class="il"><tr><th>Référence</th><th>Désignation</th><th class="num">Qté</th><th class="num">P.U. HTVA</th><th class="num">Total HTVA</th></tr>
    ${items.map((i) => `<tr><td>${i.pn}</td><td>${esc(fr[i.pn] ?? i.desc)}</td><td class="num">${i.qty}</td><td class="num">${formatEur(i.unit, "fr")}</td><td class="num">${formatEur(i.qty * i.unit, "fr")}</td></tr>`).join("")}
  </table>
  <div class="totals"><div><span>Total HTVA</span><span>${formatEur(sub, "fr")}</span></div><div><span>TVA 21 %</span><span>${formatEur(vat, "fr")}</span></div><div class="grand"><span>Total TVAC</span><span>${formatEur(sub + vat, "fr")}</span></div></div>
  <div class="pay">Paiement à 30 jours sur le compte BE98 7654 3210 9876 (fictif). Marchandise livrée au dépôt du client. Toute réclamation doit être introduite dans les 8 jours.</div>
  <div class="inv-foot">Thermo-Distri SRL · conditions générales de vente au verso · données fictives</div>
</div>`
  return { body, css: invoiceCss }
}

const plateCss = `
.plate-bg { width: 100%; height: 100%; padding: 14mm; background: linear-gradient(135deg, #c9ced3 0%, #eef0f2 40%, #b8bec4 100%); display: flex; align-items: center; justify-content: center }
.plate-bg.white { background: linear-gradient(160deg, #f4f4f2 0%, #ffffff 45%, #dcdcd8 100%) }
.plate { background: #fbfbf7; border: 1px solid #888; border-radius: 3mm; width: 150mm; padding: 5mm 6mm; box-shadow: 0 1mm 2mm rgba(0,0,0,.25); font-size: 9pt }
.plate .top { display: flex; justify-content: space-between; align-items: center; border-bottom: 1.5px solid #222; padding-bottom: 2mm; margin-bottom: 2mm }
.plate .brand { font-weight: 700; font-size: 16pt; letter-spacing: 1px }
.plate table { width: 100%; border-collapse: collapse }
.plate td { padding: 0.8mm 1mm; border-bottom: 0.5px solid #bbb; font-size: 8.8pt }
.plate td:first-child { color: #444; width: 48% }
.plate .bar { margin-top: 2.5mm; height: 11mm; background: repeating-linear-gradient(90deg, #111 0 0.6mm, #fff 0.6mm 1.1mm, #111 1.1mm 2.1mm, #fff 2.1mm 2.6mm, #111 2.6mm 2.9mm, #fff 2.9mm 3.8mm) }
.plate .marks { display: flex; justify-content: space-between; font-size: 7pt; margin-top: 1.5mm; color: #333 }
`

const nameplate = (s: NonClaimScenario, b: NonClaimBinding, catalog: Catalog): NonClaimRendered => {
  const model = modelByCode(catalog, b.asset.model)
  const noordwind = s.variant === "nameplate_noordwind"
  const rows: ReadonlyArray<readonly [string, string]> = noordwind
    ? [
        ["Model / Modèle / Model", `${model.code}  (${model.name})`],
        ["Serial No. / N° de série / Serienr.", b.asset.serial],
        ["Type", model.kind],
        ["Refrigerant / Koudemiddel", "R290 · 0,9 kg · GWP 3"],
        ["PS max (HP / LP)", "31 bar / 15 bar"],
        ["Power supply / Voeding", "230 V ~ 50 Hz · 16 A"],
        ["IP rating", "IPX4"],
        ["Production date", `${b.asset.serial.slice(3, 5)}/W${b.asset.serial.slice(5, 7)}`]
      ]
    : [
        ["Type / Type", `${model.code}`],
        ["N° de série / Serienummer", b.asset.serial],
        ["Catégorie / Categorie", "I2E(S) · B23P / C13 / C33"],
        ["Puissance nominale Pn (80/60 °C)", "5,4 – 26,8 kW"],
        ["PMS / Max. druk CV", "3 bar"],
        ["Alimentation / Voeding", "230 V ~ 50 Hz · 95 W"],
        ["Gaz / Gas", "G20 / G25 · 20/25 mbar"],
        ["Classe NOx", "6"]
      ]
  const body = `<div class="page"><div class="plate-bg${noordwind ? "" : " white"}"><div class="plate">
    <div class="top"><span class="brand">${noordwind ? "NOORDWIND" : "ARDENNE THERMIQUE"}</span>${noordwind ? logos.noordwind : logos.ardenne}</div>
    <table>${rows.map(([k, val]) => `<tr><td>${esc(k)}</td><td>${esc(val)}</td></tr>`).join("")}</table>
    <div class="bar"></div>
    <div class="marks"><span>CE · ${noordwind ? "Made in Belgium (fictional)" : "Fabriqué en Belgique (fictif)"}</span><span>${noordwind ? "noordwind.example" : "ardenne-thermique.example"}</span></div>
  </div></div></div>`
  return { body, css: plateCss, size: { widthMm: 200, heightMm: 150 } }
}

const plainLetterCss = `
.ul { padding: 18mm 22mm; font-size: 10.5pt; line-height: 1.5 }
.ul .from { margin-bottom: 8mm }
.ul .to { margin-left: auto; width: 70mm; margin-bottom: 8mm }
.ul .place { text-align: right; margin-bottom: 6mm }
.ul .subject { font-weight: 700; margin-bottom: 5mm }
.ul p { margin: 0 0 3.5mm }
.ul .sig { display: block; margin-top: 2mm }
`

const unrelatedLetter = (s: NonClaimScenario, b: NonClaimBinding, catalog: Catalog): NonClaimRendered => {
  const rng = makeRng(hashSeed(s.id))
  const lang = s.fillLanguage
  const model = modelByCode(catalog, b.asset.model)
  const noun = productNoun[b.asset.brand][lang]
  const written = addDays(s.receivedDate, -rng.int(1, 4))
  const appointment = addDays(s.receivedDate, rng.int(10, 20))
  const from = `<div class="from">${esc(b.customer.name)}<br>${esc(b.site.street)}<br>${esc(b.site.postal_code)} ${esc(b.site.city)}<br>${esc(b.customer.email)}</div>`
  const to = `<div class="to">${caloraAddress[lang].map(esc).join("<br>")}</div>`
  const content =
    s.variant === "appointment_letter"
      ? `<div class="subject">Betreft: verplaatsen onderhoudsafspraak</div>
<p>Beste,</p>
<p>U heeft ons laten weten dat het jaarlijkse onderhoud van onze ${noun} (${esc(model.name)}) gepland staat op ${formatDate(appointment, "nl", "long")} in de voormiddag. Helaas zijn wij die dag niet thuis.</p>
<p>Kan de afspraak verplaatst worden naar een dag in de week erna, bij voorkeur na 13 uur? Het toestel werkt verder goed, er is geen storing.</p>
<p>U kan mij bereiken op ${esc(b.customer.phone)}.</p>
<p>Met vriendelijke groeten,</p>`
      : `<div class="subject">Re: installation certificate for renovation premium</div>
<p>Dear Calora team,</p>
<p>For our application for a regional renovation premium we need a signed installation certificate for the ${esc(model.name)} ${noun} you installed at the address above on ${formatDate(b.asset.install_date, "en", "long")}, together with a copy of the original invoice.</p>
<p>The premium office also asks for the installer's certification number. Could you send these documents by email? There is nothing wrong with the unit; it has been working well.</p>
<p>Many thanks in advance,</p>`
  const body = `<div class="page ul">${from}${to}<div class="place">${esc(b.site.city)}, ${formatDate(written, lang, "long")}</div>${content}${signatureSvg(hashSeed(s.id))}<div>${esc(b.customer.name)}</div></div>`
  return { body, css: plainLetterCss }
}

export const renderNonClaim = (s: NonClaimScenario, b: NonClaimBinding, catalog: Catalog): NonClaimRendered => {
  switch (s.variant) {
    case "maintenance_invoice":
      return maintenanceInvoice(s, b, catalog)
    case "wholesaler_invoice":
      return wholesalerInvoice(s, b, catalog)
    case "nameplate_noordwind":
    case "dataplate_ardenne":
      return nameplate(s, b, catalog)
    case "appointment_letter":
    case "certificate_request":
      return unrelatedLetter(s, b, catalog)
  }
}
