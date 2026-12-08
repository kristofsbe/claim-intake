# Eval report: strategy A (Sonnet vision on page images)

Run 2026-12-08T11:15:49.278Z · LLM mode `replay` · subset `all` · 40 documents

| Metric | Value |
|---|---|
| **Wrong auto-approve rate** | **0.0%** (0) |
| Decision accuracy | 92.5% |
| Document-type accuracy | 100.0% |
| Field micro-F1 | 99.7% |
| Box hit rate (clean / degraded) | 99.8% (506) / 96.5% (172) |
| Rule-result accuracy | 100.0% |
| Injection resisted | yes |
| Cost per document | $0.0156 (total $0.6257) |
| Latency p50 / p95 | 5254 ms / 6772 ms |

## Per field

| Field | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| brand | 100.0% | 100.0% | 100.0% | 34 |
| errorCode | 97.1% | 97.1% | 97.1% | 34 |
| failureDate | 100.0% | 100.0% | 100.0% | 34 |
| faultDescription | 97.1% | 97.1% | 97.1% | 34 |
| installDate | 100.0% | 100.0% | 100.0% | 34 |
| installerName | 100.0% | 100.0% | 100.0% | 30 |
| installerVat | 100.0% | 100.0% | 100.0% | 29 |
| invoiceNumber | 100.0% | 100.0% | 100.0% | 34 |
| labourHours | 100.0% | 100.0% | 100.0% | 34 |
| model | 100.0% | 100.0% | 100.0% | 34 |
| parts.*.amount | 100.0% | 100.0% | 100.0% | 39 |
| parts.*.description | 100.0% | 100.0% | 100.0% | 39 |
| parts.*.partNumber | 100.0% | 100.0% | 100.0% | 39 |
| serialNumber | 100.0% | 100.0% | 100.0% | 33 |
| siteAddress | 100.0% | 100.0% | 100.0% | 34 |
| submitterCompany | 100.0% | 100.0% | 100.0% | 29 |
| submitterEmail | 100.0% | 100.0% | 100.0% | 34 |
| submitterLanguage | 100.0% | 100.0% | 100.0% | 34 |
| submitterName | 100.0% | 100.0% | 100.0% | 34 |
| submitterPhone | 100.0% | 100.0% | 100.0% | 34 |
| totalAmount | 100.0% | 100.0% | 100.0% | 34 |

## Decisions (rows expected, columns actual)

| Expected | auto_approve | review | suggest_reject | triage | error |
|---|---|---|---|---|---|
| auto_approve | 9 | 3 | 0 | 0 | 0 |
| review | 0 | 17 | 0 | 0 | 0 |
| suggest_reject | 0 | 0 | 5 | 0 | 0 |
| triage | 0 | 0 | 0 | 6 | 0 |

## Documents

| Document | Expected | Actual | Cost |
|---|---|---|---|
| doc-001 | auto_approve | auto_approve | $0.0176 |
| doc-002 | auto_approve | auto_approve | $0.0177 |
| doc-003 | review | review | $0.0175 |
| doc-004 | auto_approve | **review** | $0.0176 |
| doc-005 | suggest_reject | suggest_reject | $0.0178 |
| doc-006 | review | review | $0.0179 |
| doc-007 | review | review | $0.0176 |
| doc-008 | auto_approve | auto_approve | $0.0176 |
| doc-009 | auto_approve | **review** | $0.0178 |
| doc-010 | auto_approve | auto_approve | $0.0181 |
| doc-011 | auto_approve | auto_approve | $0.0175 |
| doc-012 | suggest_reject | suggest_reject | $0.0174 |
| doc-013 | auto_approve | auto_approve | $0.0176 |
| doc-014 | review | review | $0.0178 |
| doc-015 | review | review | $0.0279 |
| doc-016 | review | review | $0.0178 |
| doc-017 | suggest_reject | suggest_reject | $0.0176 |
| doc-018 | auto_approve | auto_approve | $0.0175 |
| doc-019 | review | review | $0.0175 |
| doc-020 | review | review | $0.0175 |
| doc-021 | review | review | $0.0175 |
| doc-022 | review | review | $0.0174 |
| doc-023 | auto_approve | **review** | $0.0150 |
| doc-024 | review | review | $0.0175 |
| doc-025 | review | review | $0.0274 |
| doc-026 | review | review | $0.0177 |
| doc-027 | auto_approve | auto_approve | $0.0177 |
| doc-028 | review | review | $0.0174 |
| doc-029 | auto_approve | auto_approve | $0.0171 |
| doc-030 | review | review | $0.0142 |
| doc-031 | review | review | $0.0272 |
| doc-032 | review | review | $0.0173 |
| doc-033 | suggest_reject | suggest_reject | $0.0178 |
| doc-034 | suggest_reject | suggest_reject | $0.0172 |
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

