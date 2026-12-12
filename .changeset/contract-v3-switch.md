---
"pledgestack-bundler-pledgepack": major
"pledgestack-server": minor
"pledgestack-cli": minor
---

Builds now require pledgepack >= 0.6.0 (CONTRACT-V3). pledgepack builds the served client (one entry per route and per island, shared and vendor chunks, `.br`/`.gz` siblings) and the server modules; the esbuild `client.js` hydration bundle is removed. Pages load exactly their own chunks with `modulepreload` and SRI on every render path, including streamed and prerendered HTML, and JS budgets count brotli bytes (default 100 kB, see docs/guides/js-budgets.md). Diagnostics v2 (file, line, column, code frame) are printed. `pledgestack-server` exports `./route-assets`.
