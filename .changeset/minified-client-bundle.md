---
"pledgestack-bundler-pledgepack": patch
---

The production hydration bundle (`/__pledge__/client.js`) is now minified and built with `process.env.NODE_ENV = "production"`, so it no longer ships React's development build (1.25 MB → 253 kB on the default template).
