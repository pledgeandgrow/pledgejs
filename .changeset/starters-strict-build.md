---
"create-pledge-app": patch
---

Starters build in strict mode (ROADMAP-2 goal 106):
- The dashboard and portal pages render on the server with `export const hydration = 'none'`. Their client entries used to import `app/lib/app.ts`, which reads secrets and the database (PP-SEC-001/002, PP-CAP-001). Forms and data tables still work without JavaScript.
- The saas session route creates its session manager on the first request instead of at import, so `pledge build` no longer connects to the session store.
- The dashboard orders route comment is reworded to work around a pledgepack scanner issue: in a block comment, "export (" followed later by a string literal was read as a module specifier.
