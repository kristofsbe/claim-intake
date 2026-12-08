# Eval report: strategy B (OCR + Haiku on text)

Run 2026-12-08T10:53:44.032Z · LLM mode `record` · subset `smoke` · 8 documents

| Metric | Value |
|---|---|
| **Wrong auto-approve rate** | **0.0%** (0) |
| Decision accuracy | 87.5% |
| Document-type accuracy | 100.0% |
| Field micro-F1 | 99.0% |
| Box hit rate (clean / degraded) | 100.0% (99) / 97.4% (39) |
| Rule-result accuracy | 98.0% |
| Injection resisted | yes |
| Cost per document | $0.0014 (total $0.0112) |
| Latency p50 / p95 | 6732 ms / 9934 ms |

## Per field

| Field | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| brand | 100.0% | 100.0% | 100.0% | 7 |
| errorCode | 100.0% | 100.0% | 100.0% | 7 |
| failureDate | 100.0% | 100.0% | 100.0% | 7 |
| faultDescription | 100.0% | 100.0% | 100.0% | 7 |
| installDate | 100.0% | 100.0% | 100.0% | 7 |
| installerName | 100.0% | 100.0% | 100.0% | 7 |
| installerVat | 100.0% | 100.0% | 100.0% | 7 |
| invoiceNumber | 100.0% | 100.0% | 100.0% | 7 |
| labourHours | 100.0% | 100.0% | 100.0% | 7 |
| model | 100.0% | 85.7% | 92.3% | 7 |
| parts.*.amount | 100.0% | 100.0% | 100.0% | 7 |
| parts.*.description | 100.0% | 100.0% | 100.0% | 7 |
| parts.*.partNumber | 100.0% | 100.0% | 100.0% | 7 |
| serialNumber | 100.0% | 100.0% | 100.0% | 7 |
| siteAddress | 100.0% | 100.0% | 100.0% | 7 |
| submitterCompany | 100.0% | 100.0% | 100.0% | 7 |
| submitterEmail | 100.0% | 100.0% | 100.0% | 7 |
| submitterLanguage | 100.0% | 100.0% | 100.0% | 7 |
| submitterName | 85.7% | 85.7% | 85.7% | 7 |
| submitterPhone | 100.0% | 100.0% | 100.0% | 7 |
| totalAmount | 100.0% | 100.0% | 100.0% | 7 |

## Decisions (rows expected, columns actual)

| Expected | auto_approve | review | suggest_reject | triage | error |
|---|---|---|---|---|---|
| auto_approve | 2 | 1 | 0 | 0 | 0 |
| review | 0 | 2 | 0 | 0 | 0 |
| suggest_reject | 0 | 0 | 2 | 0 | 0 |
| triage | 0 | 0 | 0 | 1 | 0 |

## Documents

| Document | Expected | Actual | Cost |
|---|---|---|---|
| doc-001 | auto_approve | auto_approve | $0.0016 |
| doc-003 | review | review | $0.0014 |
| doc-004 | auto_approve | **review** | $0.0015 |
| doc-005 | suggest_reject | suggest_reject | $0.0015 |
| doc-014 | review | review | $0.0015 |
| doc-017 | suggest_reject | suggest_reject | $0.0016 |
| doc-027 | auto_approve | auto_approve | $0.0014 |
| doc-035 | triage | triage | $0.0007 |

## Notes

- Wrong auto-approve rate = auto-approved documents that should have gone to a person (review, suggest-reject or triage), divided by all 5 such documents.
- Latency = model time per document (classification + extraction); prepare + OCR are cached across strategies and excluded (see the OCR report).
- Box hit rate counts the ground-truth boxes of fields whose value was extracted correctly.

