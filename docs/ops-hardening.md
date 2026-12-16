# Ops hardening: self-hosting checklist (ROADMAP goal 99)

PledgeStack's first-class targets are `pledge start` (Node) and Docker
(`pledge docker`). Managed platforms are optional. Work through this list
before you put an app that has a login on the internet.

## 1. Build and verify

- [ ] Build in CI, not on the server: `pledge build`. A build fails with exit
      code 3 on capability, secret, boundary, budget, CSP or policy
      violations (CONTRACT §4) — do not work around it with `unsafe` keys.
- [ ] Prove the deployed bundle is the one built from source: `pledge verify --dist <deployed dir>`
      (rebuilds with the same `SOURCE_DATE_EPOCH` and compares byte for byte).
- [ ] Keep the signed SBOM next to the release: set `PLEDGE_SBOM_SIGN_KEY` in
      CI so `pledge build` writes `bom.cdx.json.sig` and `bom.cdx.json.pub`
      next to the CycloneDX SBOM (`bom.cdx.json`).
- [ ] Run `pledge doctor` and `pledge audit` on the release commit; every
      escape hatch must carry a `// SAFETY:` reason.

## 2. Headers and TLS

- [ ] Terminate TLS in front of the app (Caddy, nginx, a load balancer) with
      TLS 1.2+; redirect HTTP to HTTPS. HSTS is sent by default.
- [ ] Keep the default security headers: CSP with `default-src 'self'`,
      script hashes from the build manifest, Trusted Types
      (`require-trusted-types-for 'script'`), `Referrer-Policy: no-referrer`,
      no `X-Powered-By` or version headers. `pledge start` logs a warning for
      every `unsafe.*` key that weakens them, and `security: 'strict'` refuses
      them.
- [ ] If you serve an onion service, set `onionLocation` so browsers learn the
      `.onion` address.
- [ ] Set `trustedProxies` only to the proxy addresses you actually run, so
      client IPs and `X-Forwarded-*` headers cannot be spoofed.

## 3. Secrets

- [ ] Secrets come from the environment or a secret manager, never from the
      repository. Wrap them with `secretFromEnv()` from `@pledgestack/secret`:
      a `Secret` throws if it is stringified or serialised, and the build
      fails if one is reachable from client code.
- [ ] Only variables prefixed `PUBLIC_` may be read by client code.
- [ ] Rotate the session secret with `pledge auth rotate-secret`. Set
      `session.store` (`'redis'` or your own store) so sessions are
      revocable; the default is a stateless signed cookie, and
      `security: 'strict'` refuses a session block without a shared store.
- [ ] Use a shared rate-limit store (Redis) in production; the per-process
      store is for development.

## 4. Least privilege and sandboxing

- [ ] Declare each route's capabilities (`export const capabilities = ['db'] as const`).
      `pledge start` derives the egress allowlist and Node's `--permission`
      flags from them: the process can read only the app directory, write
      only declared paths, and reach only declared hosts.
- [ ] List the hosts the server reaches without HTTP in `egress.allow`, as
      `host` or `host:port`: the database, Redis, SMTP, a tracing collector.
      The allowlist covers raw TCP and TLS sockets, UDP and DNS lookups as
      well as `fetch`, so an undeclared one fails with `EgressDeniedError`.
      Inside a request the matched route's own hosts apply, plus this list.
      It is a guard inside the process, not a kernel boundary: for that, see
      `pledge start --sandbox` below.
- [ ] Run as an unprivileged user; the Docker image built by `pledge docker`
      does this.
- [ ] On Linux, add `pledge start --sandbox` (or `sandbox: 'landlock'`) to
      run under a Landlock profile through `landrun` or bubblewrap.

## 5. Data, logs and backups

- [ ] Back up the database daily, encrypt backups, and test a restore
      at least once per quarter.
- [ ] Keep the default minimal logging: truncated IPs, request IDs instead of
      user identifiers, and fields marked `pii()` redacted.
- [ ] Keep analytics and web-vitals reporting off unless you configure them
      with a consent check.
- [ ] Wire the GDPR export and deletion operations to your schemas before
      launch, and test them.

## 6. Keep it current

- [ ] Follow a supported release channel ([releasing.md](releasing.md)); apply
      `pledge upgrade` with its codemods.
- [ ] Subscribe to security advisories ([SECURITY.md](../SECURITY.md)).

## 7. Deploy and operate (ROADMAP-2 goals 181–190)

- [ ] Deploy from a template: `pledge deploy init --target node|docker|procfile|render|fly|helm`
      ([deploy/targets.md](deploy/targets.md)). `pledge docker` images are
      distroless and non-root; run them read-only (`pledge docker check`).
- [ ] Point liveness at `/health` and readiness at `/ready`; give SIGTERM
      30 s (in-flight requests and jobs finish, `PLEDGE_SHUTDOWN_DRAIN_MS`).
- [ ] More than one instance? Set `instances` (or `PLEDGE_INSTANCES`) and
      run `pledge doctor`: it fails when sessions, rate limits, caches or jobs
      live in process memory.
- [ ] Release with expand/contract migrations
      ([deploy/zero-downtime.md](deploy/zero-downtime.md)).
- [ ] Back up and run the restore drill ([deploy/backups.md](deploy/backups.md)).
- [ ] Turn on tracing (`initTracing` with an OTLP endpoint): requests,
      actions, DB queries and jobs share one trace; values are scrubbed.
- [ ] Know the incident commands: `pledge sessions revoke --all`,
      `pledge auth rotate-secret --revoke-all`, `pledge maintenance on`.

## Verify the deployed build at startup (`pledge start --verify`)

`pledge build` ends by writing `<outDir>/__pledge__/build-integrity.json`: the
sha256 of every file in the build output. `pledge start --verify` re-hashes the
tree before listening and refuses to serve when a file changed, went missing,
or a `.js`/`.html`/`.json` file appeared that the build did not write. Under
`security: 'strict'` the check runs without the flag whenever the record exists.

Set `PLEDGE_BUILD_SIGN_KEY` (32-byte hex Ed25519 seed) when building to sign
the record, and `PLEDGE_BUILD_TRUSTED_KEYS` (comma-separated hex public keys)
on the server to require that signer. Without trusted keys the check proves
the tree matches its own record, which catches corrupted or partly tampered
deploys, but not an attacker who can rewrite every file.
