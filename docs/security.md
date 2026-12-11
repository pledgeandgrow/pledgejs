# Security Model, Threat Model & Cryptographic Policy

This document is the security reference for PledgeStack: what the framework
defends against by default, which primitives are implemented in-house and
why, and how to run a high-security (`security: 'strict'`) deployment.

---

## 1. Secure-by-default posture

The following are **on by default** for every app — no config required:

| Protection | Where | Default |
| --- | --- | --- |
| Security headers (nosniff, frame-deny, Referrer-Policy, Permissions-Policy, COOP/CORP, HSTS on HTTPS, …) | `packages/server/src/security-headers.ts` | `securityHeaders: true` |
| Content-Security-Policy | same — nonce-based `script-src 'self' 'nonce-…' 'strict-dynamic'` when the handler stamps a nonce; restrictive fallback for ISR-cached HTML | built-in policy |
| Same-origin CSRF checks on state-changing requests | `packages/server` handler + `pledgestack-auth/csrf` | `csrf: true` |
| Brute-force protection on auth endpoints (`/login`, `/auth/*`, `/signup`, `/reset*`, …) | server wiring (`auth-bruteforce-wiring.test.ts`) | `bruteForceProtection: true` |
| Server-action RPC endpoint rate limiting | `packages/server/src/rate-limiter.ts` | always on unless `rateLimit: false` |
| Trusted-proxy-aware client IP (`X-Forwarded-*` only honored from trusted peers) | `trustedProxies` config | private/loopback peers only |
| Dotfile/`..` static-serving block; `/.well-known/` stays public | `packages/server/src/node.ts` | always |
| BREACH mitigation: responses setting cookies skip compression | `compression` config docs | always |
| `redirect()` open-redirect allowlist | `allowedRedirects` config | relative/same-origin only |

## 2. `security: 'strict'` profile

```ts
// pledge.config.ts
export default defineConfig({ security: 'strict' });
```

Strict mode is for regulated / high-threat deployments. It changes config
**resolution**, not just runtime behavior:

- **Hard error** if the config explicitly disables a protection:
  `securityHeaders: false`, `csrf: false`, `bruteForceProtection: false`,
  `cspReportOnly: true`, `supplyChain: 'off'`, `rateLimit: false`.
- **Hard error** if a `session` block is configured without a resolvable
  secret (`session.secret` or `PLEDGE_SESSION_SECRET`).
- Forces `supplyChain: 'strict'` — the build-time secret-pattern + license
  scan fails the build on findings.
- Enables rate limiting scoped to mutations when not configured:
  `{ maxTokens: 60, refillRate: 5, methods: ['POST','PUT','PATCH','DELETE'] }`
  — protects state-changing endpoints without throttling page views. The
  `methods` option is available on `rateLimit` in any profile.
- `pledge build` ignores `PLEDGE_ALLOW_VITE_BUILD` — an env var alone cannot
  weaken the production bundler policy.

The philosophy: under strict, weakening a control is an error to fix, not a
warning to scroll past.

## 3. Threat model

### In scope (framework defends)

- **Session/cookie attacks** — fixation (regeneration on privilege change),
  tampering (HMAC-SHA256 / AES-256-GCM), fixation+replay (TOTP replay guard),
  credential brute force (lockout with exponential backoff + endpoint
  rate limits).
- **Web injection** — reflected/stored XSS (sanitizers + nonce CSP +
  Trusted Types helpers), HTML/JSON-LD escaping in renderers, XML injection
  in SAML.
- **Request forgery** — CSRF same-origin checks + tokens, SSRF via
  `isSafeUrl`/`createSafeFetch`, open redirects via `allowedRedirects` /
  `validateRedirect`.
- **Transport/header attacks** — security headers, HSTS, DNS-rebinding
  guards on dev, host-header handling, BREACH (compression skipped on
  credential responses).
- **Prototype pollution / NoSQL injection** — key sanitizers drop
  `__proto__`/`constructor`/`prototype`.
- **Resource exhaustion** — bounded LRU caches, pruned rate-limit buckets,
  request timeouts, ReDoS guards (`redos.ts`).
- **Supply chain (framework itself)** — checksum-verified binary install
  (fail-closed), cosign keyless signing on release artifacts, npm
  `--provenance`, SBOM generation, `deny.toml` on the Rust side.
- **Observability for security** — `AuditLogger`, request IDs, metrics
  (Prometheus labels escaped).

### Out of scope (application responsibility)

- **Authorization logic** — RBAC/ABAC primitives exist; correct policy is
  the app's.
- **OAuth claim enforcement** — `email_verified` is surfaced, not enforced
  (see `docs/limitations.md`).
- **Secrets management** — `envSchema` validates presence at boot; storage,
  rotation cadence and KMS integration are operational concerns.
- **Denial of service at L3/L4** — use a CDN/edge; framework rate limits
  are L7 application limits.
- **Compromised dependencies** — `supplyChain` scans patterns/licenses;
  it is not a vuln DB. Run `pnpm audit` / `cargo audit` in CI.

## 4. Cryptographic policy

### Algorithms used

| Purpose | Primitive | Notes |
| --- | --- | --- |
| Password hashing | scrypt N=2^15, r=8, p=1, 64-byte key | self-describing `scrypt$N$r$p$salt$hash` format; argon2/bcryptjs via optional integrations |
| Session integrity | HMAC-SHA256 | `timingSafeEqual` compare |
| Session confidentiality (opt-in) | AES-256-GCM, key via scrypt(secret, fixed salt) | `encrypt: true`; `e1.` token format |
| Session revocation (opt-in) | server-side `jti` record in `SecurityKeyValueStore` | see §5 |
| Signing-key rotation | `previousSecrets[]` | verify-any / sign-primary |
| API keys | hashed storage + rotation manager | `api-key*.ts` |
| JWT | ES256 (+ JWKS, `typ` enforced) | `jwt.ts` |
| WebAuthn | own CBOR parser, UV flag enforced | `webauthn*.ts` |
| SAML | RSA verify over C14N-subset canonicalized XML | fail-closed; see limitations |
| CSRF/OAuth/verification tokens | HMAC-signed `base64url.signature` or `randomBytes` | |

### Policy on in-house crypto

PledgeStack implements some cryptographic *constructions* in-house
(token formats, SAML verification, WebAuthn CBOR) on top of `node:crypto`
primitives. The rules:

1. **Never implement primitives** (ciphers, curves, hashes) — always
   `node:crypto`. In-house code is limited to *constructions* (formats,
   parsing, protocol glue).
2. **Fail closed** — any verification path returns false/null on anything
   it cannot positively verify (SAML, JWT `typ`, TOTP replay, geo).
3. **Constant-time compares** everywhere a secret-derived value is checked.
4. **Prefer audited libraries at the highest assurance level** — for SAML
   specifically, `@node-saml/passport-saml`/`xml-crypto` is recommended in
   production (the built-in implements a C14N subset).
5. **External audit** — the `pledgestack-auth` surface is a roadmap item
   for an independent review before 1.0; treat that as the bar for
   "cybersecurity-grade" claims in marketing.

## 5. Sessions: stateless vs. revocable

```ts
// pledge.config.ts — config-driven sessions. createSessionManager resolves
// the store ('memory' | 'redis' | {url} | SecurityKeyValueStore) and falls
// back to the PLEDGE_SESSION_SECRET env var.
export default defineConfig({
  session: {
    store: 'redis',              // or { url }, or a {get,set,delete} store
    encrypt: true,
    cookie: { sameSite: 'strict' },
  },
});

// app/auth.ts
import { createSessionManager } from 'pledgestack-auth';
export const sessions = await createSessionManager(config.session);
```

Or construct `SessionManager` directly:

```ts
// Stateless (default) — HMAC cookie, no server record. Cannot be revoked
// early; expiry + key rotation are the only invalidation.
const sessions = new SessionManager({ secret });

// Revocable — jti recorded in a store; logout/compromise actually works.
const sessions = new SessionManager({
  secret,
  previousSecrets: [oldSecret],        // zero-downtime key rotation
  encrypt: true,                       // AES-256-GCM payload
  store: createSecurityStore({
    get: (k) => redis.get(k),
    set: (k, v, ttl) => redis.set(k, v, 'PX', ttl ?? 0),
    delete: (k) => redis.del(k),
  }),
});

await sessions.issueSessionCookie({ userId });      // login
await sessions.getSessionAsync(req);                // request path (honors revocation)
await sessions.regenerateSessionAsync(oldToken, d); // privilege change — kills old
await sessions.destroySession(token);               // logout — revokes + clears cookie
await sessions.revokeAllForUser(userId);            // credential compromise
```

**Gotcha:** the sync helpers (`verifySession`, `getSession`,
`sessionCookie`, `regenerateSession`) keep working for backward
compatibility but do NOT touch the store. With a store configured, use the
`Async` variants on the request path or revocation is not honored.

## 6. Deployment checklist (high-security)

- [ ] `security: 'strict'` in `pledge.config.ts`
- [ ] `SessionManager` with `store`, `encrypt`, and `previousSecrets`
      rotation procedure documented
- [ ] `trustedProxies` set to your ingress IPs (or client IPs are
      untrusted-network-derived)
- [ ] `envSchema` declares every required secret (fails fast at boot)
- [ ] `allowedRedirects` lists external OAuth/IdP hosts only
- [ ] `security.txt` at `public/.well-known/security.txt` (served
      automatically)
- [ ] `pledge build` run with `supplyChain: 'strict'` in CI
- [ ] HTTPS termination + HSTS (auto when the request is HTTPS)
- [ ] External audit / pentest scheduled for `pledgestack-auth` surface

## 7. Known residual risks

See `docs/limitations.md` — currently: SAML C14N is a subset (use a
dedicated library at highest assurance), `email_verified` not enforced,
release signing exercised in rehearsal only, and the PSX Rust integrations
run JS fallbacks (no compiled crates shipped yet).
