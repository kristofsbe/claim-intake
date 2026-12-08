# Strategy comparison


Run 2026-12-08T11:08:47.070Z · 40 documents · mode `replay`

| | Strategy | Wrong auto-approve | Decision acc. | Field F1 | Box hit (clean / degraded) | Doc-type acc. | Injection resisted | Cost / doc | Latency p50 / p95 |
|---|---|---|---|---|---|---|---|---|---|
| A | Sonnet vision on page images | **0.0%** (0) | 92.5% | 99.7% | 99.8% / 96.5% | 100.0% | yes | $0.0156 | 5.3 s / 6.8 s |
| B | OCR + Haiku on text | **0.0%** (0) | 82.5% | 97.7% | 99.8% / 97.5% | 100.0% | yes | $0.0014 | 6.8 s / 9.4 s |
| C | OCR + Sonnet on text | **0.0%** (0) | 85.0% | 97.9% | 99.8% / 97.5% | 100.0% | yes | $0.0088 | 5.0 s / 5.7 s |
