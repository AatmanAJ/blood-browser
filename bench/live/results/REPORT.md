# Live public-site comparison

Generated from compact JSONL results; raw HTML and stderr are not retained.

| Cohort | Unique rows | Strict comparable | Blood W/L/T | Blood median / p95 | Chrome median / p95 |
|---|---:|---:|---:|---:|---:|
| Main | 1200 | 618 | 562/56/0 | 1834 / 11439 ms | 4465 / 10952 ms |
| React list | 56 | 44 | 43/1/0 | 1554 / 5692 ms | 5188 / 9335 ms |
| React marker | 185 | 149 | 132/17/0 | 2131 / 12154 ms | 5442 / 14303 ms |

## Method

`node bench/live/run.mjs --limit=1200 --jobs=6 --timeout=12 --out=out/live-1200-v2.jsonl`; React cohort uses `--domains=bench/live/react.txt --jobs=3`. Each engine is launched with a fresh temporary HOME, pairs run concurrently, order alternates by hostname, and both use load readiness. Strict comparison requires both successful, non-challenge pages, >=8 body tokens, token overlap >=0.70, and body-token ratio >=0.70. Excluded rows include failures, challenges, and mismatched body content.

## Limitations

These are cold process wall times with concurrent paired navigation, not isolated JS execution. Load does not prove complete hydration or equivalent network completion. Public sites change, rate-limit, geolocate, and serve browser-specific content. `sites.csv` is sanitized verification data only.
