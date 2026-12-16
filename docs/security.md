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
| Same-origin CSRF checks on state-changing requests; double-submit token for no-JS form posts in a `__Host-pledge_csrf` cookie on Secure requests (`__pledge_csrf` on plain-HTTP dev; on a Secure request only the `__Host-` name is read), issued by `csrfToken()` from `pledgestack/server` | `packages/server` handler + `pledgestack-auth/csrf` (`csrf.test.ts`) | `csrf: true` |
| Brute-force protection on auth endpoints (`/login`, `/auth/*`, `/signup`, `/reset*`, …) | server wiring (`auth-bruteforce-wiring.test.ts`) | `bruteForceProtection: true` |
| Server-action RPC endpoint rate limiting | `packages/server/src/rate-limiter.ts` | always on unless `rateLimit: false`; `pledge start` refuses the per-process store in production unless `rateLimit.store` is shared (`redisRateLimitStore`) or `rateLimit.allowPerProcessStore: true` declares one instance (`rate-limit-store.ts`) |
| Trusted-proxy-aware client IP (`X-Forwarded-*` only honored from trusted peers) | `trustedProxies` config | private/loopback peers only |
| Dotfile/`..` static-serving block; `/.well-known/` stays public | `packages/server/src/node.ts` | always |
| BREACH mitigation: responses setting cookies skip compression | `compression` config docs | always |
| `redirect()` open-redirect allowlist | `allowedRedirects` config | relative/same-origin only |
| Isolation headers: COOP `same-origin-allow-popups`, CORP `same-origin`, restrictive `Permissions-Policy`; COEP `credentialless` under `security: 'strict'` | `isolationDefaults` in `security-headers.ts` (`isolation-headers.test.ts`) | **opt-out per header**: `isolationHeaders: { coop, corp, coep, permissionsPolicy }`, each a value or `false`. COEP is off in `standard` because it breaks third-party iframes (payment widgets) that do not send CORP/COEP. |
| CSP / Trusted Types violation reports at `/__pledge__/csp-report` (rate-limited, query strings stripped, grouped) | `csp-reports.ts`; summary in `<outDir>/csp-reports.json`, shown by `pledge doctor` | always |

## 2. `security: 'strict'` profile

```ts
// pledge.config.ts
export default defineConfig({ security: 'strict' });
```

Strict mode is for regulated / high-threat deployments. It changes config
**resolution**, not just runtime behavior:

- **Hard error** if the config explicitly disables a protection:
  `securityHeaders: false`, `csrf: false`, `bruteForceProtection: false`,
  `cspReportOnly: true`, `supplyChain: 'off'`, `rateLimit: false`, or any
  `unsafe.*` key.
- **Hard error** if a `session` block is configured without a resolvable
  secret (`session.secret` or `PLEDGE_SESSION_SECRET`), or without a
  revocation-capable store (`session.store` unset or `'memory'`).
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
  `--provenance`, SBOM generation, `deny.toml` in the `pledgepack` repo.
- **Observability for security** — `AuditLogger`, request IDs, metrics
  (Prometheus labels escaped).

### Out of scope (application responsibility)

- **Authorization logic** — RBAC/ABAC primitives exist; correct policy is
  the app's.
- **OAuth claim enforcement** — `OAuthManager` rejects a login when the IdP
  returns `email_verified: false` (`requireEmailVerified`, default `true`).
  Providers that omit the claim (GitHub) pass through; checking those, and
  any other claim, is the app's job.
- **Secrets management** — `envSchema` validates presence at boot; storage,
  rotation cadence and KMS integration are operational concerns.
- **Denial of service at L3/L4** — use a CDN/edge; framework rate limits
  are L7 application limits.
- **Compromised dependencies** — `supplyChain` scans patterns/licenses;
  it is not a vuln DB. Run `pnpm audit` (or your package manager's
  equivalent) in CI.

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
   specifically, use `createXmlCryptoVerifier()` (delegates to
   `@node-saml/xml-crypto`) in production; the built-in verifier implements
   a C14N subset.
5. **External audit** — the `pledgestack-auth` surface is a roadmap item
   for an independent review before 1.0; treat that as the bar for
   "cybersecurity-grade" claims in marketing.

## 5. Sessions: stateless vs. revocable

<!-- docs-example: compile-only — needs a Redis server -->
<!-- docs-example-setup
declare const config: { session: Parameters<typeof createSessionManager>[0] };
-->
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

<!-- docs-example: compile-only — needs a Redis server -->
<!-- docs-example-setup
declare const redis: { get(k: string): Promise<string | null>; set(k: string, v: string, mode: 'PX', ttl: number): Promise<unknown>; del(k: string): Promise<unknown> };
declare const req: import('pledgestack-shared').PledgeRequest;
declare const secret: string, oldSecret: string, userId: string, oldToken: string, token: string;
declare const d: import('pledgestack-auth').SessionData;
-->
```ts
// Stateless (default) — HMAC cookie, no server record. Cannot be revoked
// early; expiry + key rotation are the only invalidation.
const stateless = new SessionManager({ secret });

// Revocable — jti recorded in a store; logout/compromise actually works.
const sessions = new SessionManager({
  secret,
  previousSecrets: [oldSecret],        // zero-downtime key rotation
  encrypt: true,                       // AES-256-GCM payload
  store: createSecurityStore({
    get: (k) => redis.get(k),
    set: async (k, v, ttl) => { await redis.set(k, v, 'PX', ttl ?? 0); },
    delete: async (k) => { await redis.del(k); },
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

### Account-takeover protections

`pledgestack-auth` ships three defences (ROADMAP-2 goal 154,
`packages/auth/src/account-takeover.test.ts`):

- **Credential stuffing**: `CredentialStuffingDetector` blocks a source
  (an IP or IP prefix) that fails logins against more than 5 different
  accounts, or more than 30 times, in 15 minutes. Use it next to
  `AccountLockoutManager`, which only sees one account at a time. Give a
  blocked source the same response as a wrong password. Account names and
  sources are hashed before they are stored.
- **Breached passwords**: `validateNewPassword(password, validatePasswordStrength)`
  also checks the password against the Have I Been Pwned range API. This is
  **on by default**; pass `{ breachedCheck: false }` to turn it off.
  *Privacy note:* the server sends only the first 5 hex characters of the
  password's SHA-1 hash to `api.pwnedpasswords.com` (k-anonymity), with
  response padding on. The service sees neither the password nor its full
  hash, nor which of the ~800 hashes in the reply matched. It does see your
  server's IP address and the time of the request. If the service cannot be
  reached, the check fails open (`breach.checked === false`) so sign-ups keep
  working; reject instead if your policy requires the check. Under the
  runtime egress allowlist, add `api.pwnedpasswords.com` to `allowedHosts`
  or turn the check off.
- **New devices**: `NewDeviceNotifier.onLogin({ userId, deviceId })` calls
  your `notify` callback (email, push) the first time an account signs in
  from a device id it has not seen in 180 days. It stores HMACs of
  `(userId, deviceId)` only. The notice carries the user agent and the IP
  truncated to /24 (IPv4) or /48 (IPv6).

Forms add their own layers: `action({ protect })` with `<Form guard>`
checks a signed single-use form token, a honeypot, a minimum fill time,
proof of work that gets harder after failures, per-form rate limits and
lockouts, and refuses fields outside the form. See
[hardened forms](guides/hardened-forms.md).

## 6. Deployment checklist (high-security)

- [ ] `security: 'strict'` in `pledge.config.ts`
- [ ] `SessionManager` with `store`, `encrypt`, and `previousSecrets`
      rotation procedure documented
- [ ] `rateLimit.store` set to a shared store (`redisRateLimitStore`) when
      more than one instance runs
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

See [`docs/status/STATUS.md`](status/STATUS.md#known-limitations) (known
limitations). Among them: the built-in SAML C14N is a subset (use the
`@node-saml/xml-crypto` verifier at highest assurance), the Linux seccomp
profile is recorded but not enforced, and npm provenance has not yet been
exercised by an actual publish run.

## 8. Exploit-class table

The security roadmap as a table (ROADMAP goal 33, Fid's
`security-roadmap.md` format): **exploit class → mechanism → test that must
fail → status**. A class is `covered` only when every test it names exists
and runs in CI; `partial` means the mechanism exists but does not yet reach
every sink or input; `open` means planned.

Machine-checked by `scripts/check-exploit-table.mjs` (CI): every `covered`
row must name at least one existing test, every named test must exist, and
the IDs must match the "Exploit classes" list in `SECURITY.md`.
`pledge qualify` turns this table into JSON evidence (goal 50).

| ID | Exploit class | Mechanism | Test that must fail | Status |
| --- | --- | --- | --- | --- |
| `xss` | Cross-site scripting (XSS) | `SafeHtml` typed HTML sinks (`html` tagged template, `unsafeHtml`); Trusted Types CSP with the framework `pledge` policy; sink audit of `innerHTML`/`dangerouslySetInnerHTML` | `packages/shared/src/safe-html.test.ts`, `packages/server/src/typed-sinks.test.ts`, `packages/shared/src/sink-audit.test.ts`, `packages/client/src/trusted-types.test.ts`, `typetests/safe-types.typetest.ts` | covered |
| `sql-injection` | SQL injection | `sql` tagged template; `DatabaseAdapter.query()` takes only `SqlQuery` | `packages/shared/src/sql.test.ts`, `packages/server/src/typed-sinks.test.ts`, `typetests/safe-types.typetest.ts` | covered |
| `open-redirect` | Open redirect | `SafeUrl` for `redirect()`, `Location` headers and guards; `validateRedirect` + `allowedRedirects` | `packages/shared/src/safe-url.test.ts`, `packages/auth/src/open-redirect.test.ts`, `packages/server/src/typed-sinks.test.ts` | covered |
| `path-traversal` | Path traversal | `SafePath` for static serving, image sources, SEO file reads and uploads; dotfile block | `packages/shared/src/safe-path.test.ts`, `packages/server/src/static-security.test.ts`, `packages/server/src/typed-sinks.test.ts` | covered |
| `csrf` | Cross-site request forgery | Same-origin checks on state-changing requests and the action endpoint; `pledgestack-auth/csrf` tokens | `packages/auth/src/csrf.test.ts`, `packages/server/src/action-security.test.ts` | partial |
| `secret-leak` | Secret leak to the client | `Secret<T>` (throws on serialization, redacted in logs); client-bundle secret/server-only detection in the pledgepack module graph | `packages/secret/src/secret.test.ts`, `packages/bundler-pledgepack/src/contract.test.ts` | covered |
| `unvalidated-input` | Unvalidated input | `Untrusted<T>` request inputs (`req.input`, `untrustedInput()`) read through `validate(schema, input)` | `packages/shared/src/untrusted.test.ts`, `packages/server/src/typed-sinks.test.ts` | partial |
| `supply-chain` | Supply-chain module abuse | Capability manifests (`export const capabilities`), build-time enforcement in pledgepack, runtime egress allowlist, Node permission model in `pledge start` | `packages/bundler-pledgepack/src/contract-fixtures.test.ts`, `packages/server/src/runtime-security.test.ts` | covered |
| `ssrf` | Server-side request forgery | `createSafeFetch`/`serverFetch` (private-address block, DNS pinning, per-hop re-validation) | `packages/auth/src/ssrf-fixes.test.ts` | covered |
| `dns-rebinding` | DNS rebinding | Host header validation | `packages/server/src/dns-rebinding.test.ts` | partial |
| `brute-force` | Brute force | Rate limiting and lockout on auth endpoints and the action endpoint | `packages/server/src/rate-limiter.test.ts`, `packages/server/src/auth-bruteforce-wiring.test.ts` | partial |
| `tenant-leak` | Tenant data leak | Tenant scope enforced on every query | — | open |

### Untrusted request inputs (migration)

Route handlers, loaders and actions receive `req.input` — params, search
params, headers, cookies and body as `Untrusted<...>` values — and server
code can call `untrustedInput()`. Read them through
`validate(schema, req.input.params)` (any object with `safeParse`/`parse`,
or a predicate). The raw `req.params`/`req.query`/`req.cookies` fields and
the `params()`/`searchParams()`/`cookies()` helpers still return plain
values for compatibility; they will be deprecated once apps have migrated.

To make the compiler enforce it, type the handler's request as
`UntrustedRequest` (from `pledgestack/server`): its raw `params`, `query`,
`headers`, `cookies` and `body` fields do not exist, so the only way to
the values is `validate(schema, req.input.x)`. `defineApiRoute(handler,
{ validate })` hands its handler an `UntrustedRequest`. The ESLint rule
`pledge/no-unvalidated-input` reports the same reads (plus
`req.url.searchParams`) in handlers typed with the looser `PledgeRequest`;
`typetests/untrusted-request.typetest.ts` and
`packages/eslint-plugin-pledge/src/untrusted-input-lint.test.ts` keep the
types and the rule in agreement.

### Escape hatches

`unsafeHtml`, `unsafeSql`, `unsafeUrl`, `unsafePath` and `unsafeUnwrap`
require a justification string. `pledge audit` lists them, together with
`dangerouslySetInnerHTML`, raw SQL string queries, DOM HTML sinks, relaxed
CSP sources, granted capabilities and config opt-outs, and exits 1 for any
without a `// SAFETY: <reason>` comment on the same or the previous line.
The ESLint rule `pledge/require-safety-comment` reports the same findings.
