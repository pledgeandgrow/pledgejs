---
"pledgestack-auth": patch
"pledgestack-server": patch
"pledgestack-client": patch
"pledgestack": patch
---

Fixes found while raising test coverage (ROADMAP goals 95 and 191):

- **auth:** `conditions.ipInRange('10.0.0.0/')` matched every address (an empty prefix length parsed as `/0`); a malformed prefix now never matches. `ApiKeyManager.rotate()` refuses an expired key instead of reviving it for the grace period, and never extends a key's life. `analyzeRegex` / `createSafeRegex` now flag nested quantifiers such as `(a+)+` and `(\w+\s?)*`.
- **server:** `verifySbomSignature` accepted a signature from any Sigstore identity. It now pins the signer (`signer` argument, or `PLEDGE_SBOM_SIGNER_IDENTITY` and `PLEDGE_SBOM_SIGNER_ISSUER`) and returns false without one, so `pledge deploy` under `security: 'strict'` needs those set when the build ships a signed SBOM. `verifySigstoreSignature`, which was a stub, no longer reports `verified: true`. Error-boundary stack sanitizing kept file paths and mangled function names; it now keeps the names and drops the paths. An empty `PLEDGE_SECRET` no longer hides `SESSION_SECRET`.
- **client:** selective hydration's viewport check shrank the viewport by `rootMargin` instead of growing it, so small visible islands waited for the observer. A failed queued mutation no longer also raises an unhandled rejection.
