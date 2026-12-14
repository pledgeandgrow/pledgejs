---
"create-pledge-app": minor
"pledgestack": patch
---

Starters pass `pledge doctor` with no warnings: they declare `capabilities` without a bare `net` grant, the toolkit starters read secrets with `secretFromEnv()` (and depend on `@pledgestack/secret`). `pledge doctor` reports an in-memory session store as info in development and as a warning in production.
