---
"pledgestack-bundler-pledgepack": minor
"pledgestack": minor
---

Per-page JS budget report (ROADMAP goal 79): `jsBudgetReport`/`jsBudgetReportFromManifest`/`formatJsBudgetReport` measure each route's `js_bytes` from the v2 manifest against `jsBudgets` (default `DEFAULT_JS_BUDGET`, exact or `/*` prefix routes); `pledge build` prints the table. `@pledgestack/kit` gets framework capability grants (`db`, `env`, `fs`).
