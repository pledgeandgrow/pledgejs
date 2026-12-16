---
"@pledgestack/kit": minor
---

Hardened forms: `action({ protect: 'default' | 'public' | 'strict' | {...} })` with `myAction.issueGuard()` and `<Form guard>`. A guarded form is checked, cheapest first, for per-form rate limits and lockouts per IP and account, a signed single-use form token bound to the browser, user, action and fields, refusal of fields outside the form, a honeypot, a minimum fill time, and proof of work (SHA-256, solved in the browser, no third party) whose difficulty rises after failures. Every refusal returns one generic error and is audited with its reason (`meta.guard`). `createUploader` now refuses active content (PDF JavaScript, launch actions, embedded files; images carrying HTML, script or PHP) and takes an optional `scan` hook with a `quarantine` store. New exports: `memoryGuardStore`, `difficultyFor`, `honeypotName`, `solvePow`, `checkPow`, `findActiveContent`, `GUARD_FIELD`, `POW_FIELD`, `GUARD_ERROR`, `RATE_LIMIT_ERROR` and their types.
