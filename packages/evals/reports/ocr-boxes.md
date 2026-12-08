# OCR box report

Run 2026-12-08T02:57:26.697Z · 34 claim documents · 680 ground-truth boxes · no LLM

Prepare (render, orientation, deskew, contrast) → OCR (PDF text layer or tesseract nld+fra+eng) → SourceLocator with the **ground-truth values** → boxes mapped back to the original page → hit when IoU ≥ 0.5 with the ground-truth box.

| Subset | Hit rate | Boxes |
| --- | --- | --- |
| Clean | 99.8% | 506 |
| Degraded (photo/scan) | 96.6% | 174 |
| All | 99.0% | 680 |
| Clean PDFs through tesseract (text layer ignored) | 99.0% | 506 |

Clean documents are PDFs with a text layer, so their boxes come from `pdftotext`; degraded documents (photos and scans) go through page preparation and tesseract. The last row OCRs the clean PDFs' rendered pages with tesseract, to show the OCR path on clean input.

## Per field

| Field | Hit rate (clean) | Hit rate (degraded) | Precision | Boxes |
| --- | --- | --- | --- | --- |
| brand | 100.0% | 100.0% | 100.0% | 34 |
| submitterCompany | 100.0% | 100.0% | 100.0% | 29 |
| installerName | 100.0% | 100.0% | 100.0% | 30 |
| installerVat | 100.0% | 100.0% | 100.0% | 29 |
| submitterEmail | 100.0% | 100.0% | 100.0% | 34 |
| submitterPhone | 100.0% | 100.0% | 100.0% | 34 |
| submitterName | 100.0% | 100.0% | 100.0% | 34 |
| siteAddress | 100.0% | 100.0% | 100.0% | 34 |
| serialNumber | 100.0% | 100.0% | 100.0% | 33 |
| model | 100.0% | 77.8% | 100.0% | 34 |
| installDate | 100.0% | 100.0% | 100.0% | 34 |
| failureDate | 100.0% | 100.0% | 100.0% | 34 |
| errorCode | 100.0% | 88.9% | 100.0% | 34 |
| faultDescription | 100.0% | 100.0% | 100.0% | 34 |
| parts.*.partNumber | 100.0% | 100.0% | 100.0% | 39 |
| parts.*.description | 100.0% | 100.0% | 100.0% | 39 |
| parts.*.amount | 100.0% | 100.0% | 100.0% | 39 |
| labourHours | 96.0% | 77.8% | 93.9% | 34 |
| totalAmount | 100.0% | 88.9% | 100.0% | 34 |
| invoiceNumber | 100.0% | 100.0% | 100.0% | 34 |

## Per layout

| Layout | Hit rate | Boxes |
| --- | --- | --- |
| ardenne_form (degraded) | 100.0% | 40 |
| ardenne_form | 100.0% | 129 |
| generic_installer_form (degraded) | 97.5% | 40 |
| generic_installer_form | 99.3% | 142 |
| letter (degraded) | 98.1% | 54 |
| letter | 100.0% | 95 |
| noordwind_form (degraded) | 90.0% | 40 |
| noordwind_form | 100.0% | 140 |

## By input

| Subset | Hit rate | Boxes |
| --- | --- | --- |
| pdf_text | 99.8% | 506 |
| tesseract | 96.6% | 174 |
| typed | 99.3% | 584 |
| handwritten | 96.9% | 96 |

Latency per document (prepare + OCR + locate): p50 1165 ms, p95 4286 ms.

## Misses

| Document | Field | Found | IoU |
| --- | --- | --- | --- |
| doc-004 | model | no | 0.00 |
| doc-004 | labourHours | yes | 0.47 |
| doc-008 | errorCode | no | 0.00 |
| doc-008 | labourHours | no | 0.00 |
| doc-021 | labourHours | yes | 0.49 |
| doc-023 | totalAmount | no | 0.00 |
| doc-030 | model | no | 0.00 |
