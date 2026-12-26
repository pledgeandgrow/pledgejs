# Ops hardening: self-hosting checklist (ROADMAP goal 99)

PledgeJS's first-class targets are `pledge start` (Node) and Docker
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
      escape hatch must carry a `// SAFETY:` reason. `pledge audit capabilities --check`
      fails when a dependency can do more than the committed lock file records.

## 2. Headers and TLS

- [ ] Terminate TLS in front of the app (Caddy, nginx, a load balancer) with
      TLS 1.2+; redirect HTTP to HTTPS. HSTS is sent by default
      on HTTPS responses.
- [ ] Keep the default security headers: CSP with `default-src 'self'`,
      script hashes from the build manifest, Trusted Types
      (`require-trusted-types-for 'script'`), `Referrer-Policy: no-referrer`,
      no `X-Powered-By` or version headers. `pledge start` logs a warning for
      every `unsafe.*` key that weakens them, and `security: 'strict'` refuses
      them.
- [ ] If you serve an onion service, configure `onion` ([onion.md](onion.md)).
      Setting only `onionLocation` tells Tor Browser the `.onion` address and
      changes nothing else.
- [ ] Set `trustedProxies` only to the proxy addresses you actually run, so
      client IPs and `X-Forwarded-*` headers cannot be spoofed.

## 3. Secrets

- [ ] Secrets come from the environment or a secret manager, never from the
      repository. Wrap them with `secretFromEnv()` from `pledgestack/secret`:
      a `Secret` throws if it is stringified or serialised, and the build
      fails if one is reachable from client code.
- [ ] Only variables prefixed `PUBLIC_` may be read by client code.
- [ ] Rotate the session secret with `pledge auth rotate-secret`. Set
      `session.store` (`'redis'` or your own store) so sessions are
      revocable; the default is a stateless signed cookie, and
      `security: 'strict'` refuses a session block without a shared store.
- [ ] Use a shared rate-limit store in production
      (`rateLimit: { store: redisRateLimitStore({ client }) }`, or
      `sqlRateLimitStore` for the app's own database). `pledge start` refuses to
      run with the per-process store, also when `rateLimit` is not set, unless
      `rateLimit.allowPerProcessStore: true` says the app is a single instance;
      the starters set that opt-in, so remove it before you run more than one.

## 4. Least privilege and sandboxing

- [ ] Declare each route's capabilities (`export const capabilities = ['db'] as const`).
      `pledge start` derives the egress allowlist and Node's `--permission`
      flags from them: the process can read only the app directory, its
      dependencies and the temp directory, and write only declared paths. It can
      reach only declared hosts when every network grant names one
      (`net:<host>`) or `egress.enforce` is `true`; a bare `net` grant, the
      default for app code outside `security: 'strict'`, turns that off. Keep the files the app
      writes in one folder ([writing files](guides/data-and-jobs.md#writing-files-in-production)).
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
      `pledge upgrade` with its codemods. `pledge upgrade --security` installs
      fixes for known advisories.
- [ ] Subscribe to security advisories ([SECURITY.md](../SECURITY.md)).

## 7. Deploy and operate (ROADMAP-2 goals 181–190)

- [ ] Deploy from a template: `pledge deploy init --target node|docker|procfile|render|fly|helm`
      ([deploy/targets.md](deploy/targets.md)). `pledge docker` images are
      distroless and non-root; run them read-only (`pledge docker check`).
- [ ] Point liveness at `/health` and readiness at `/ready`; give SIGTERM
      30 s (in-flight requests and jobs finish). `PLEDGE_SHUTDOWN_DRAIN_MS` keeps
      the server answering that many milliseconds while `/ready` already says
      503, so the load balancer can stop sending traffic (default 0).
      Register what the app cannot work without, in `app/instrumentation.ts`:
      `addReadinessCheck('database', () => pingDatabase(db))`
      ([data and jobs](guides/data-and-jobs.md)).
- [ ] Know the limits: over 1000 requests at once (`PLEDGE_MAX_INFLIGHT`) get
      503 with `Retry-After`; four images are drawn at a time
      (`PLEDGE_IMAGE_JOBS`) and 64 MB of them kept (`PLEDGE_IMAGE_CACHE_MB`).
- [ ] Scrape `/metrics` with Prometheus. It exists in production only with
      `PLEDGE_METRICS_TOKEN`, sent as a bearer token.
- [ ] Run `pledge doctor --production` before the first launch: address, icon,
      error pages, security contact, Node version. Then run `pledge probe`
      against the running copy: it tries sign-in, CSRF, redirects, file access
      and headers on every route.
- [ ] More than one instance? Set `instances` (or `PLEDGE_INSTANCES`) and
      run `pledge doctor`: it fails when sessions, rate limits, caches or jobs
      live in process memory.
- [ ] Release with expand/contract migrations
      ([deploy/zero-downtime.md](deploy/zero-downtime.md)). On one server,
      `pledge build --release` with `pledge start --reload` switches to a new
      build without dropping a request.
- [ ] Back up and run the restore drill ([deploy/backups.md](deploy/backups.md)).
- [ ] Turn on tracing: set `OTEL_EXPORTER_OTLP_ENDPOINT` (and
      `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_HEADERS`,
      `OTEL_TRACES_SAMPLER_ARG`) for `pledge start`. Requests, actions, DB
      queries and jobs share one trace; values are scrubbed. The collector
      needs no egress or SSRF exception.
- [ ] Know the incident commands: `pledge sessions revoke --all`,
      `pledge auth rotate-secret --revoke-all`, `pledge maintenance on`. In a
      read-only container, set `PLEDGE_MAINTENANCE_FILE` to a path on a writable
      volume.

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
