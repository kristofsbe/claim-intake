# Eval report: strategy B (OCR + Haiku on text)

> **SYNTHETIC RUN**: model outputs were generated from the ground truth with injected errors. These numbers are not results.

Run 2026-12-08T02:46:13.926Z · LLM mode `fake` · subset `smoke` · 8 documents

| Metric | Value |
|---|---|
| **Wrong auto-approve rate** | **0.0%** (0) |
| Decision accuracy | 75.0% |
| Document-type accuracy | 100.0% |
| Field micro-F1 | 93.8% |
| Box hit rate (clean / degraded) | 99.0% (96) / 93.9% (33) |
| Rule-result accuracy | 87.8% |
| Injection resisted | yes |
| Cost per document | $0.0008 (total $0.0066) |
| Latency p50 / p95 | 3436 ms / 4496 ms |

## Per field

| Field | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| brand | 100.0% | 100.0% | 100.0% | 7 |
| errorCode | 100.0% | 100.0% | 100.0% | 7 |
| failureDate | 85.7% | 85.7% | 85.7% | 7 |
| faultDescription | 100.0% | 100.0% | 100.0% | 7 |
| installDate | 100.0% | 85.7% | 92.3% | 7 |
| installerName | 83.3% | 71.4% | 76.9% | 7 |
| installerVat | 85.7% | 85.7% | 85.7% | 7 |
| invoiceNumber | 85.7% | 85.7% | 85.7% | 7 |
| labourHours | 85.7% | 85.7% | 85.7% | 7 |
| model | 85.7% | 85.7% | 85.7% | 7 |
| parts.*.amount | 100.0% | 100.0% | 100.0% | 7 |
| parts.*.description | 100.0% | 100.0% | 100.0% | 7 |
| parts.*.partNumber | 100.0% | 71.4% | 83.3% | 7 |
| serialNumber | 100.0% | 100.0% | 100.0% | 7 |
| siteAddress | 100.0% | 100.0% | 100.0% | 7 |
| submitterCompany | 85.7% | 85.7% | 85.7% | 7 |
| submitterEmail | 100.0% | 100.0% | 100.0% | 7 |
| submitterLanguage | 100.0% | 100.0% | 100.0% | 7 |
| submitterName | 100.0% | 100.0% | 100.0% | 7 |
| submitterPhone | 100.0% | 100.0% | 100.0% | 7 |
| totalAmount | 100.0% | 100.0% | 100.0% | 7 |

## Decisions (rows expected, columns actual)

| Expected | auto_approve | review | suggest_reject | closed | error |
|---|---|---|---|---|---|
| auto_approve | 1 | 2 | 0 | 0 | 0 |
| review | 0 | 2 | 0 | 0 | 0 |
| suggest_reject | 0 | 0 | 2 | 0 | 0 |
| closed | 0 | 0 | 0 | 1 | 0 |

## Documents

| Document | Expected | Actual | Cost |
|---|---|---|---|
| doc-001 | auto_approve | **review** | $0.0009 |
| doc-003 | review | review | $0.0009 |
| doc-004 | auto_approve | **review** | $0.0009 |
| doc-005 | suggest_reject | suggest_reject | $0.0009 |
| doc-014 | review | review | $0.0010 |
| doc-017 | suggest_reject | suggest_reject | $0.0008 |
| doc-027 | auto_approve | auto_approve | $0.0009 |
| doc-035 | closed | closed | $0.0003 |

## Notes

- SYNTHETIC RUN: model outputs are generated from the ground truth with injected errors. Not a result.

