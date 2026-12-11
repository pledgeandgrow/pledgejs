---
"pledgestack": minor
---

High-security positioning: `security: 'strict'` config profile and revocable/encrypted sessions.

- `pledge.config.ts` accepts `security: 'strict'` — hard-fails config resolution when a protection is explicitly disabled (`securityHeaders`, `csrf`, `bruteForceProtection`, `cspReportOnly`, `supplyChain: 'off'`, `rateLimit: false`), forces `supplyChain: 'strict'`, enables rate limiting by default, and closes the `PLEDGE_ALLOW_VITE_BUILD` escape hatch at `pledge build`.
- `SessionManager` (`pledgestack-auth`) gains real server-side revocation via `AuthConfig.store` (`issueSession`, `verifySessionAsync`, `getSessionAsync`, `revokeSession`, `revokeAllForUser`, `destroySession`, `regenerateSessionAsync`), zero-downtime signing-key rotation via `previousSecrets`, and AES-256-GCM encrypted session payloads via `encrypt: true`.
- `session` block in `pledge.config.ts` + `createSessionManager` (`pledgestack-auth`) build a config-driven `SessionManager` — resolves `PLEDGE_SESSION_SECRET`, `'memory'`/`'redis'`/custom stores.
- `rateLimit` accepts `methods: string[]` to scope limiting to those HTTP methods; strict mode uses mutations-only limits.
- `OAuthManager` accepts `requireEmailVerified: true` — rejects logins where the IdP reports `email_verified: false` (only when the claim is present).
- `SAMLConfig.signatureVerifier` delegates signature verification to an external XML-DSig library (fail-closed — no silent fallback to the built-in verifier).
- Scaffolded apps now include `public/.well-known/security.txt`; the `saas` template also ships a configured `session` block and a `GET/POST/DELETE /api/session` example showing issue/verify/revoke.
- `pledge serve`/`pledge preview` now emit the same default security headers as the Node server (frame-deny, Permissions-Policy, COOP/CORP, Origin-Agent-Cluster, X-Permitted-Cross-Domain-Policies).
- New `SECURITY.md` (disclosure policy) and `docs/security.md` (threat model, cryptographic policy, strict-mode deployment checklist).
