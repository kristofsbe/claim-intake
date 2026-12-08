/**
 * Email texts in the submitter's language (nl, fr, en), plus internal mails
 * to the claims team.
 */
import type { Language } from "@claim-intake/domain"

export type SubmitterMailKind = "approved" | "rejected" | "info_requested"

export interface SubmitterMailInput {
  readonly kind: SubmitterMailKind
  readonly language: Language
  readonly name: string | null
  readonly reference: string
  readonly serial: string | null
  readonly reason: string | null
  readonly amount: number | null
}

const money = (n: number | null, lang: Language) =>
  n === null
    ? ""
    : new Intl.NumberFormat(lang === "en" ? "en-BE" : `${lang}-BE`, { style: "currency", currency: "EUR" }).format(n)

export const submitterMail = (i: SubmitterMailInput): { subject: string; text: string } => {
  const ref = `${i.reference}${i.serial ? ` (${i.serial})` : ""}`
  const amount = money(i.amount, i.language)
  switch (i.language) {
    case "nl": {
      const hello = `Beste ${i.name ?? "klant"},`
      const bye = "Met vriendelijke groeten,\nDe garantiedienst van Calora Services"
      if (i.kind === "approved")
        return {
          subject: `Uw garantieclaim ${i.reference} is goedgekeurd`,
          text: `${hello}\n\nUw garantieclaim ${ref} is goedgekeurd${amount ? ` voor ${amount} (excl. btw)` : ""}. U hoeft niets meer te doen; de terugbetaling volgt binnen 14 dagen.\n\n${bye}\n`
        }
      if (i.kind === "rejected")
        return {
          subject: `Uw garantieclaim ${i.reference} is afgewezen`,
          text: `${hello}\n\nWe hebben uw garantieclaim ${ref} zorgvuldig bekeken, maar kunnen ze helaas niet goedkeuren.\n\nReden: ${i.reason ?? "-"}\n\nBent u het hier niet mee eens? Antwoord dan op deze e-mail.\n\n${bye}\n`
        }
      return {
        subject: `Meer informatie nodig voor garantieclaim ${i.reference}`,
        text: `${hello}\n\nOm uw garantieclaim ${ref} te kunnen behandelen, hebben we meer informatie nodig:\n\n${i.reason ?? "-"}\n\nAntwoord gerust op deze e-mail.\n\n${bye}\n`
      }
    }
    case "fr": {
      const hello = `Bonjour ${i.name ?? ""},`.replace(" ,", ",")
      const bye = "Cordialement,\nLe service garantie de Calora Services"
      if (i.kind === "approved")
        return {
          subject: `Votre demande de garantie ${i.reference} est acceptée`,
          text: `${hello}\n\nVotre demande de garantie ${ref} est acceptée${amount ? ` pour ${amount} (HTVA)` : ""}. Vous n'avez rien d'autre à faire ; le remboursement suivra sous 14 jours.\n\n${bye}\n`
        }
      if (i.kind === "rejected")
        return {
          subject: `Votre demande de garantie ${i.reference} est refusée`,
          text: `${hello}\n\nNous avons examiné attentivement votre demande de garantie ${ref}, mais nous ne pouvons malheureusement pas l'accepter.\n\nMotif : ${i.reason ?? "-"}\n\nSi vous n'êtes pas d'accord, répondez simplement à cet e-mail.\n\n${bye}\n`
        }
      return {
        subject: `Informations complémentaires pour la demande ${i.reference}`,
        text: `${hello}\n\nPour traiter votre demande de garantie ${ref}, nous avons besoin d'informations complémentaires :\n\n${i.reason ?? "-"}\n\nIl vous suffit de répondre à cet e-mail.\n\n${bye}\n`
      }
    }
    case "en": {
      const hello = `Dear ${i.name ?? "customer"},`
      const bye = "Kind regards,\nThe Calora Services warranty team"
      if (i.kind === "approved")
        return {
          subject: `Your warranty claim ${i.reference} is approved`,
          text: `${hello}\n\nYour warranty claim ${ref} is approved${amount ? ` for ${amount} (excl. VAT)` : ""}. There is nothing else you need to do; the refund follows within 14 days.\n\n${bye}\n`
        }
      if (i.kind === "rejected")
        return {
          subject: `Your warranty claim ${i.reference} was rejected`,
          text: `${hello}\n\nWe reviewed your warranty claim ${ref} carefully but unfortunately cannot approve it.\n\nReason: ${i.reason ?? "-"}\n\nIf you disagree, simply reply to this email.\n\n${bye}\n`
        }
      return {
        subject: `More information needed for warranty claim ${i.reference}`,
        text: `${hello}\n\nTo handle your warranty claim ${ref}, we need some more information:\n\n${i.reason ?? "-"}\n\nJust reply to this email.\n\n${bye}\n`
      }
    }
  }
}

export const teamAddresses = {
  hanne: "Hanne Claes <hanne@calora.example>",
  mathieu: "Mathieu Lambert <mathieu@calora.example>",
  sofie: "Sofie Janssens <sofie@calora.example>"
} as const

export const fromAddress = "Calora Warranty <warranty@calora.example>"

export const reminderMail = (name: string, reference: string, waited: string, url: string) => ({
  subject: `Reminder: claim ${reference} has been waiting for review for ${waited}`,
  text: `Hi ${name},\n\nClaim ${reference} has been waiting for your review for ${waited}.\n\nReview it here: ${url}\n\n— claim-intake\n`
})

export const escalationMail = (name: string, reference: string, waited: string, url: string) => ({
  subject: `Escalated: claim ${reference} waiting ${waited}`,
  text: `Hi ${name},\n\nClaim ${reference} has been waiting for review for ${waited} and is now assigned to you.\n\nReview it here: ${url}\n\n— claim-intake\n`
})
