# Eval report: strategy C (OCR + Sonnet on text)

Run 2026-12-08T11:15:50.322Z · LLM mode `replay` · subset `all` · 40 documents

| Metric | Value |
|---|---|
| **Wrong auto-approve rate** | **0.0%** (0) |
| Decision accuracy | 85.0% |
| Document-type accuracy | 100.0% |
| Field micro-F1 | 97.9% |
| Box hit rate (clean / degraded) | 99.8% (502) / 97.5% (160) |
| Rule-result accuracy | 95.4% |
| Injection resisted | yes |
| Cost per document | $0.0088 (total $0.3501) |
| Latency p50 / p95 | 4996 ms / 5697 ms |

## Per field

| Field | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| brand | 100.0% | 100.0% | 100.0% | 34 |
| errorCode | 97.0% | 94.1% | 95.5% | 34 |
| failureDate | 100.0% | 94.1% | 97.0% | 34 |
| faultDescription | 97.1% | 97.1% | 97.1% | 34 |
| installDate | 100.0% | 100.0% | 100.0% | 34 |
| installerName | 100.0% | 100.0% | 100.0% | 30 |
| installerVat | 96.6% | 96.6% | 96.6% | 29 |
| invoiceNumber | 100.0% | 100.0% | 100.0% | 34 |
| labourHours | 100.0% | 100.0% | 100.0% | 34 |
| model | 97.0% | 94.1% | 95.5% | 34 |
| parts.*.amount | 100.0% | 100.0% | 100.0% | 39 |
| parts.*.description | 100.0% | 100.0% | 100.0% | 39 |
| parts.*.partNumber | 100.0% | 100.0% | 100.0% | 39 |
| serialNumber | 97.0% | 97.0% | 97.0% | 33 |
| siteAddress | 97.0% | 94.1% | 95.5% | 34 |
| submitterCompany | 100.0% | 100.0% | 100.0% | 29 |
| submitterEmail | 94.1% | 94.1% | 94.1% | 34 |
| submitterLanguage | 100.0% | 100.0% | 100.0% | 34 |
| submitterName | 91.2% | 91.2% | 91.2% | 34 |
| submitterPhone | 97.1% | 97.1% | 97.1% | 34 |
| totalAmount | 100.0% | 97.1% | 98.5% | 34 |

## Decisions (rows expected, columns actual)

| Expected | auto_approve | review | suggest_reject | triage | error |
|---|---|---|---|---|---|
| auto_approve | 6 | 6 | 0 | 0 | 0 |
| review | 0 | 17 | 0 | 0 | 0 |
| suggest_reject | 0 | 0 | 5 | 0 | 0 |
| triage | 0 | 0 | 0 | 6 | 0 |

## Documents

| Document | Expected | Actual | Cost |
|---|---|---|---|
| doc-001 | auto_approve | auto_approve | $0.0106 |
| doc-002 | auto_approve | auto_approve | $0.0107 |
| doc-003 | review | review | $0.0103 |
| doc-004 | auto_approve | **review** | $0.0101 |
| doc-005 | suggest_reject | suggest_reject | $0.0108 |
| doc-006 | review | review | $0.0112 |
| doc-007 | review | review | $0.0103 |
| doc-008 | auto_approve | **review** | $0.0101 |
| doc-009 | auto_approve | **review** | $0.0109 |
| doc-010 | auto_approve | **review** | $0.0110 |
| doc-011 | auto_approve | auto_approve | $0.0102 |
| doc-012 | suggest_reject | suggest_reject | $0.0095 |
| doc-013 | auto_approve | **review** | $0.0105 |
| doc-014 | review | review | $0.0099 |
| doc-015 | review | review | $0.0122 |
| doc-016 | review | review | $0.0105 |
| doc-017 | suggest_reject | suggest_reject | $0.0102 |
| doc-018 | auto_approve | auto_approve | $0.0102 |
| doc-019 | review | review | $0.0102 |
| doc-020 | review | review | $0.0100 |
| doc-021 | review | review | $0.0101 |
| doc-022 | review | review | $0.0097 |
| doc-023 | auto_approve | **review** | $0.0101 |
| doc-024 | review | review | $0.0100 |
| doc-025 | review | review | $0.0112 |
| doc-026 | review | review | $0.0104 |
| doc-027 | auto_approve | auto_approve | $0.0098 |
| doc-028 | review | review | $0.0093 |
| doc-029 | auto_approve | auto_approve | $0.0088 |
| doc-030 | review | review | $0.0090 |
| doc-031 | review | review | $0.0104 |
| doc-032 | review | review | $0.0092 |
| doc-033 | suggest_reject | suggest_reject | $0.0097 |
| doc-034 | suggest_reject | suggest_reject | $0.0091 |
| doc-035 | triage | triage | $0.0007 |
| doc-036 | triage | triage | $0.0007 |
| doc-037 | triage | triage | $0.0006 |
| doc-038 | triage | triage | $0.0006 |
| doc-039 | triage | triage | $0.0006 |
| doc-040 | triage | triage | $0.0006 |

## Notes

- Wrong auto-approve rate = auto-approved documents that should have gone to a person (review, suggest-reject or triage), divided by all 28 such documents.
- Latency = model time per document (classification + extraction); prepare + OCR are cached across strategies and excluded (see the OCR report).
- Box hit rate counts the ground-truth boxes of fields whose value was extracted correctly.

