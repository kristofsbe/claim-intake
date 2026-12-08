import type { DocumentType, Layout } from "@claim-intake/domain"

export const documentTypeLabels: Record<DocumentType, string> = {
  claim_form: "Claim form",
  letter_claim: "Letter claim",
  invoice: "Invoice",
  appliance_photo: "Appliance photo",
  other: "Other"
}

export const documentTypes: ReadonlyArray<DocumentType> = [
  "claim_form",
  "letter_claim",
  "invoice",
  "appliance_photo",
  "other"
]

export const layoutLabels: Record<Layout, string> = {
  noordwind_form: "Noordwind form",
  ardenne_form: "Ardenne form",
  generic_installer_form: "Installer form",
  letter: "Letter",
  invoice: "Invoice",
  appliance_photo: "Photo",
  unrelated_letter: "Unrelated letter"
}

/** "NL" or "FR form, NL fill". */
export const languageLabel = (template: string, fill: string) =>
  template === fill ? template.toUpperCase() : `${template.toUpperCase()} form, ${fill.toUpperCase()} fill`
