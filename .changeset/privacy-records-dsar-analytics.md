---
"pledgestack-privacy": minor
---

Privacy toolkit (ROADMAP-2 goals 159–162, 165): `defineRetention` / `runRetention` / `scheduleRetention` (per-table retention that deletes or anonymises `.pii()` columns on a job schedule), `createConsentLedger` (append-only, hash-chained consent records with the versioned policy text as evidence; memory and SQL stores), `createDsarWorkflow` + `dsarHandler` (access and deletion requests tracked from submission to completion, identity verified by a code sent to the address on file, single-use export download), `createAnonymousAnalytics` (cookieless, first-party, aggregated counts only — no IP, user agent or visitor id) and `defineResidency` (tenants pinned to a region use only that region's database, storage and queue).
