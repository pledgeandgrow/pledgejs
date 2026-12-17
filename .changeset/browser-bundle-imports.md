---
"pledgestack": patch
---

`pledgestack/kit/react` bundles for the browser again: the kit's browser components and permission checks imported the full shared package index, which pulls in Node-only build helpers (esbuild, fs). They now import browser-safe subpaths, and a test bundles the kit's React entry for the browser.
