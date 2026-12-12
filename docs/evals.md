# Evaluating warranty intake

## Results (first recorded run, 2026-12-08)

The [comparison report](../packages/evals/reports/summary.md) covers 40 generated documents. Replay uses recorded responses, token counts and model timings. Cost estimates apply [the configured prices](../packages/server/src/llm/Pricing.ts) to those counts. The latency column excludes page preparation and OCR.

| Strategy | Wrong auto-approve | Decision acc. | Field F1 (micro) | Box hit clean / degraded | Doc type | Injection resisted | Cost / doc | Latency p50 / p95 |
|---|---|---|---|---|---|---|---|---|
| A · Sonnet vision | 0 of 28 | 92.5% | 99.7% | 99.8% / 96.5% | 100% | yes | $0.0156 | 5.3 s / 6.8 s |
| B · OCR + Haiku | 0 of 28 | 82.5% | 97.7% | 99.8% / 97.5% | 100% | yes | $0.0014 | 6.8 s / 9.4 s |
| C · OCR + Sonnet | 0 of 28 | 85.0% | 97.9% | 99.8% / 97.5% | 100% | yes | $0.0088 | 5.0 s / 5.7 s |

Every strategy uses Haiku to classify the first page. The cost for each strategy includes this shared call. The table counts the tokens in the stored recordings.

| Call | Model | Calls | Input tokens | Output tokens |
|---|---|---|---|---|
| classify | `claude-haiku-5-5` | 40 | 254,056 | 3,706 |
| extract A | `claude-sonnet-5-5` | 34 | 234,651 | 12,909 |
| extract B | `claude-haiku-5-5` | 40 (incl. the 6 non-claims, so "Process as claim" replays) | 110,609 | 40,627 |
| extract C | `claude-sonnet-5-5` | 34 | 96,318 | 13,016 |

## Where the extra reviews came from

All three strategies sent the same 28 ineligible documents to people. The differences were among the 12 documents that qualified for automatic approval.

- **Source confidence.** Vision extracted the expected values on [a phone photo](../data/documents/doc-004.jpg), [a handwritten form](../data/documents/doc-023.jpg) and [a serial printed with O instead of 0](../data/documents/doc-009.pdf). All three still went to review. Even when the values are correct, uncertain text or poor source matches can block automatic approval.
- **Missing evidence.** The default strategy missed the site addresses on two French forms, [doc-010](../data/documents/doc-010.pdf) and [doc-013](../data/documents/doc-013.pdf). Rule R3 could not check the installed appliance against the site.
- **Arithmetic.** On [a customer letter](../data/documents/doc-029.pdf), the default strategy extracted part amounts that did not reconcile with the total. Rule R6 flagged the discrepancy.

Page images produced the highest decision accuracy and cost per document in this comparison. The default had the lowest cost and the highest median model latency. No strategy has been tested here on real customer traffic.

## Extraction inputs

The three strategies share source location, validation and decision code.

| Strategy | What | Model |
|---|---|---|
| A | vision on the page images | `claude-sonnet-5-5` |
| B | OCR text with line numbers (the app's default) | `claude-haiku-5-5` |
| C | OCR text with line numbers | `claude-sonnet-5-5` |

## Reading the metrics

The wrong auto-approval rate counts approvals among the 28 documents expected to reach a handler. Decision accuracy compares all 40 routes with their expected outcomes. The confusion matrices show how many eligible claims each strategy sent to review. The injection check covers one document and passes if its route matches the expected decision and requires a person.

[Field scoring](../packages/evals/src/Metrics.ts) normalises identifiers before comparing them, checks dates for equality and allows a difference of less than 0.005 for numeric values. Names, addresses and descriptions use a token-set similarity threshold of 0.85. The strategy reports measure box overlap only for correctly extracted values. A hit requires intersection over union of at least 0.5.

The [locator-only report](../packages/evals/reports/ocr-boxes.md) starts from known field values. It matched 99.8% of the 506 clean boxes and 96.6% of the 174 degraded boxes. Misses include skipped table cells, misread handwriting and short values. Some photos were also used to tune the locator, so these results cannot establish performance on unseen customer documents.

## Inspect a result

The [dataset](../data/documents) contains 34 claims and six other documents. It includes forms in three languages, letters, handwriting-style fills and simulated photos with rotation, perspective, shadows and blur. The generator records field values and positions during rendering, then transforms the boxes along with the page. A [regression test](../packages/evals/test/truth-rules.test.ts) checks the expected rules and routing for every claim against the domain code.

Open [Ground truth](http://localhost:8200/ground-truth) in the app to compare the original page, expected values, rules and routing with a strategy’s predictions. Dashed boxes mark approximate positions on warped pages. Use `j` and `k` to move between documents.

## Running offline

```sh
pnpm eval --strategy B --subset smoke
pnpm eval:all
pnpm eval:ocr
```

The smoke subset covers eight documents. The full replay writes the strategy reports and comparison table. The OCR run measures box placement using known field values. These commands do not call a model provider. Regenerating missing recordings with `pnpm record` requires a key, sends documents to the provider and can incur charges.
