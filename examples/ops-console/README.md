# Ops Console (PledgeJS case study)

An internal operations console for staff:

- sign-in with roles and TOTP step-up;
- customers with masked, encrypted PII and GDPR export/erasure;
- refunds that need a second approver;
- feature flags, a hash-chained audit log and a health page.

It runs on SQLite. See [CASE-STUDY.md](CASE-STUDY.md) for what it shows and the measurements, and [FRICTION.md](FRICTION.md) for the framework problems found while building it.

## Run it locally

Run from the repository root, where `pnpm install` also installs `pledgepack` (set `PLEDGEPACK_BINARY` to use another binary):

```sh
pnpm install --offline
pnpm build:packages
cd examples/ops-console
NODE_ENV=production node node_modules/pledgestack/dist/bin.js build
node scripts/serve.mjs --port 4300 --fresh     # pledge start, seeded demo data
```

`.env.example` contains **generated test values** only. `serve.mjs` uses them when there is no `.env`. Sign in at `http://127.0.0.1:4300` with one of these accounts, all using the password `OPS_DEMO_PASSWORD`:

| Account | Role |
| --- | --- |
| `ada@ops.example` | admin |
| `grace@ops.example` | admin (second approver) |
| `sam@ops.example` | support |
| `vic@ops.example` | viewer |

The demo TOTP secrets are derived from `OPS_DEMO_TOTP_SEED`. Print a demo account's current code with:

```sh
node scripts/totp.mjs grace@ops.example
```

## Tests

```sh
node ../../node_modules/vitest/vitest.mjs run --maxWorkers=2     # unit tests (app/lib)
node scripts/restore-drill.mjs                                    # backup/restore drill (needs a build)
node ../../node_modules/@playwright/test/cli.js test              # e2e in the installed Chrome
# or everything, from the repo root:
node scripts/ops-console-e2e.mjs
```

## Deploying

Nothing was deployed for the case study; deployment was out of scope. These are the steps an operator would follow.

1. **Secrets.** Generate new values and never reuse `.env.example`. Keep them in a secret manager:
   - `PLEDGE_SECRET`: `openssl rand -hex 32`.
   - `PLEDGE_SESSION_SECRET`: `openssl rand -hex 32`. Rotate it with `pledge auth rotate-secret`.
   - `OPS_FIELD_KEYS=k1:$(openssl rand -base64 32)`. To rotate, prepend a new `id:key`; old keys still decrypt.
   - `PLEDGE_BACKUP_KEY`: `openssl rand -hex 32`. Store it apart from the backups.
   - `PLEDGE_METRICS_TOKEN` if `/metrics` is scraped.
   - Do **not** set `OPS_SEED` in production. Create real staff accounts and enrol TOTP with `enrollTOTP` (`pledgestack/auth`); the console has no enrolment UI yet.
2. **Build and run.** Use the container from the repository root:

   ```sh
   docker build -f examples/ops-console/Dockerfile -t ops-console .
   docker compose -f examples/ops-console/docker-compose.yml --env-file ops.env up -d
   ```

   The image is distroless and non-root, with a read-only root filesystem. The only writable paths are `/tmp` (tmpfs) and the `ops-data` volume at `/app/data`, which holds the SQLite database. **Unverified:** the image was never built for the case study, though `pledge docker check` passes on both files.
3. **One instance.** SQLite and the per-process rate limiter assume a single instance. Scaling out needs Postgres plus a shared rate-limit store.
4. **TLS.** Terminate TLS in front of the app and set `trustedProxies` in `pledge.config.ts` to the proxy's address so client IPs and `Secure` cookies are correct.
5. **Probes.**
   - Liveness: `GET /health`.
   - Readiness: `GET /api/readyz`. It checks the database. The framework's `/ready` reports draining, and any check added with `addReadinessCheck()`; this app adds none.
   - On `SIGTERM` the server drains for `PLEDGE_SHUTDOWN_DRAIN_MS`. The app then stops its timers, flushes traces and closes the database. Keep `stop_grace_period` at or above the drain time.
6. **Backups.** Run `node scripts/backup.mjs create --out /backups` on a schedule. It takes an online `VACUUM INTO` snapshot encrypted with AES-256-GCM, plus a `.sha256` file. Copy the files off the host. Run `node scripts/restore-drill.mjs` regularly. To restore, stop the app and run `node scripts/backup.mjs restore <file.plb>`. The restore refuses modified or corrupt files.
7. **Tracing.**
   - Set `OTEL_EXPORTER_OTLP_ENDPOINT` (OTLP/HTTP, for example `http://otel-collector:4318/v1/traces`) and optionally `OTEL_SERVICE_NAME`.
   - `pledge.config.ts` then allows that host through the egress allowlist and the SSRF guard. It must be set at **build and start**.
   - `pledge start` reads the same variables and exports the request spans itself (FRICTION.md F-08), but it adds `/v1/traces` to `OTEL_EXPORTER_OTLP_ENDPOINT`, while this app uses the address as it is. Set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to the full address as well: `pledge start` prefers it.
8. **Retention.** It runs every `OPS_RETENTION_EVERY_MS` (default 6 h). The audit log keeps `OPS_AUDIT_KEEP_DAYS` (default 730) and is then pruned behind a verifiable anchor.
9. **Incidents.**
   - To revoke every session, delete the `pledge:session:%` rows from `kv_store`, or rotate `PLEDGE_SESSION_SECRET`. `pledge sessions revoke` does not see app-defined stores (F-21).
   - `pledge maintenance on` works as documented.
