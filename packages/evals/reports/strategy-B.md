# Eval report: strategy B (OCR + Haiku on text)

Run 2026-12-08T11:08:46.507Z · LLM mode `replay` · subset `all` · 40 documents

| Metric | Value |
|---|---|
| **Wrong auto-approve rate** | **0.0%** (0) |
| Decision accuracy | 82.5% |
| Document-type accuracy | 100.0% |
| Field micro-F1 | 97.7% |
| Box hit rate (clean / degraded) | 99.8% (499) / 97.5% (162) |
| Rule-result accuracy | 97.5% |
| Injection resisted | yes |
| Cost per document | $0.0014 (total $0.0548) |
| Latency p50 / p95 | 6822 ms / 9401 ms |

## Per field

| Field | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| brand | 100.0% | 100.0% | 100.0% | 34 |
| errorCode | 97.0% | 94.1% | 95.5% | 34 |
| failureDate | 100.0% | 100.0% | 100.0% | 34 |
| faultDescription | 97.1% | 97.1% | 97.1% | 34 |
| installDate | 100.0% | 100.0% | 100.0% | 34 |
| installerName | 100.0% | 100.0% | 100.0% | 30 |
| installerVat | 100.0% | 100.0% | 100.0% | 29 |
| invoiceNumber | 100.0% | 100.0% | 100.0% | 34 |
| labourHours | 100.0% | 100.0% | 100.0% | 34 |
| model | 97.0% | 94.1% | 95.5% | 34 |
| parts.*.amount | 97.5% | 100.0% | 98.7% | 39 |
| parts.*.description | 97.5% | 100.0% | 98.7% | 39 |
| parts.*.partNumber | 100.0% | 100.0% | 100.0% | 39 |
| serialNumber | 100.0% | 100.0% | 100.0% | 33 |
| siteAddress | 96.8% | 88.2% | 92.3% | 34 |
| submitterCompany | 100.0% | 100.0% | 100.0% | 29 |
| submitterEmail | 91.2% | 91.2% | 91.2% | 34 |
| submitterLanguage | 100.0% | 100.0% | 100.0% | 34 |
| submitterName | 88.2% | 88.2% | 88.2% | 34 |
| submitterPhone | 97.0% | 94.1% | 95.5% | 34 |
| totalAmount | 100.0% | 97.1% | 98.5% | 34 |

## Decisions (rows expected, columns actual)

| Expected | auto_approve | review | suggest_reject | triage | error |
|---|---|---|---|---|---|
| auto_approve | 5 | 7 | 0 | 0 | 0 |
| review | 0 | 17 | 0 | 0 | 0 |
| suggest_reject | 0 | 0 | 5 | 0 | 0 |
| triage | 0 | 0 | 0 | 6 | 0 |

## Documents

| Document | Expected | Actual | Cost |
|---|---|---|---|
| doc-001 | auto_approve | auto_approve | $0.0016 |
| doc-002 | auto_approve | auto_approve | $0.0016 |
| doc-003 | review | review | $0.0014 |
| doc-004 | auto_approve | **review** | $0.0015 |
| doc-005 | suggest_reject | suggest_reject | $0.0015 |
| doc-006 | review | review | $0.0016 |
| doc-007 | review | review | $0.0016 |
| doc-008 | auto_approve | **review** | $0.0016 |
| doc-009 | auto_approve | **review** | $0.0015 |
| doc-010 | auto_approve | **review** | $0.0018 |
| doc-011 | auto_approve | auto_approve | $0.0017 |
| doc-012 | suggest_reject | suggest_reject | $0.0015 |
| doc-013 | auto_approve | **review** | $0.0016 |
| doc-014 | review | review | $0.0015 |
| doc-015 | review | review | $0.0018 |
| doc-016 | review | review | $0.0017 |
| doc-017 | suggest_reject | suggest_reject | $0.0016 |
| doc-018 | auto_approve | auto_approve | $0.0015 |
| doc-019 | review | review | $0.0012 |
| doc-020 | review | review | $0.0014 |
| doc-021 | review | review | $0.0015 |
| doc-022 | review | review | $0.0015 |
| doc-023 | auto_approve | **review** | $0.0015 |
| doc-024 | review | review | $0.0015 |
| doc-025 | review | review | $0.0015 |
| doc-026 | review | review | $0.0015 |
| doc-027 | auto_approve | auto_approve | $0.0014 |
| doc-028 | review | review | $0.0014 |
| doc-029 | auto_approve | **review** | $0.0011 |
| doc-030 | review | review | $0.0014 |
| doc-031 | review | review | $0.0014 |
| doc-032 | review | review | $0.0013 |
| doc-033 | suggest_reject | suggest_reject | $0.0014 |
| doc-034 | suggest_reject | suggest_reject | $0.0014 |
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

