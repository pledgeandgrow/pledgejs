---
"pledgestack": minor
"pledgestack-server": minor
"pledgestack-bundler-pledgepack": minor
"pledgestack-shared": minor
---

`pledge dev` runs on pledgepack's CONTRACT-V3 §6 dev server: it writes policy v2 (live diagnostics, Fast Refresh, `dev.allowed_hosts`) and loads each page's generated entries from `.pledge/gen/client/` as in production. React Fast Refresh keeps component state across edits (React development builds in the dev import map; pledgepack's reload for its own diagnostics file is filtered out of the HMR socket). A new dev overlay shows build errors, live policy diagnostics (every PP-* family), server errors and server-action errors with `file:line:column`, a code frame and a link to `docs/diagnostics.md`. Dev SSR now transforms a page's whole local import graph (extensionless relative imports, index files, CSS and asset imports) with a Node module hook instead of only the route module, and maps server errors to source lines.
