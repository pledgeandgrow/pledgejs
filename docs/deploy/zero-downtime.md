# Zero-downtime deploys (ROADMAP-2 goal 186)

A deploy replaces the instances of version N with version N+1 without a
failed request. For a while **both versions run side by side** against the
same database, so every step below exists to make that overlap safe.

Proven by `packages/server/src/zero-downtime-deploy.test.ts`: v1 serves
through a load balancer, v2's expand migration runs while v1 is live, both
versions serve the same database at once, v1 drains and exits, and a client
hammering the balancer the whole time sees no failed request.

## What the framework gives you

| Piece | Where |
|---|---|
| `/health` (liveness) and `/ready` (readiness) on the Node server | `pledge start` (goal 182) |
| SIGTERM → `/ready` answers 503 → drain delay → listener closes → in-flight requests finish → `onShutdown` hooks (e.g. `queue.shutdown()`) → exit 0 | `startNodeServer`, `onShutdown()` from `pledgestack/server` |
| `PLEDGE_SHUTDOWN_DRAIN_MS`: how long `/ready` is 503 before the listener closes | env |
| Expand/contract migration check and a Postgres `lock_timeout` | `runMigrations` in `pledgestack/kit` (goal 185) |
| A multi-instance check of sessions, rate limits, caches and jobs | `pledge doctor` with `instances` or `PLEDGE_INSTANCES` (goal 184) |
| Several releases on one machine: `pledge build --release`, then `pledge start --reload [--workers <n>]` switches to each new verified release without dropping a request; `pledge release status`, `rollback` and `prune` | CLI |
| Templates that wire probes, the drain delay and the shutdown time | `pledge deploy init --target <t>` (goal 188) |

## The procedure

1. **Before the deploy: shared state only.** Run `pledge doctor` with
   `PLEDGE_INSTANCES=2` (or `instances: 2` in `pledge.config.ts`). It fails
   when sessions, rate limits, caches or jobs live in one process's memory;
   during a deploy two processes always exist.
2. **Expand.** Ship only additive schema changes with the new version: new
   tables, new nullable columns or columns with a default, new indexes. The
   old version keeps working because nothing it uses changed. Mark what the
   new version stops using with `-- pledge:deprecate table.column`.
3. **Migrate before starting the new version.** Run the migrations once
   (a release phase, a Kubernetes Job, or a deploy step), not in every
   instance at boot. `runMigrations` refuses a DROP/RENAME/type change that
   was not deprecated in an *earlier* deploy, and on Postgres sets
   `lock_timeout` (5 s by default) so a migration waiting on a busy table
   fails instead of blocking every query.
4. **Start the new version and wait for `/ready`.** Your platform's
   readiness check (Kubernetes `readinessProbe`, Fly.io `checks`, Render
   `healthCheckPath`, a load balancer health check) must point at `/ready`.
5. **Drain the old version.** Send SIGTERM. The instance answers `/ready`
   with 503 at once and keeps serving for `PLEDGE_SHUTDOWN_DRAIN_MS` (set it a
   little above your balancer's check interval, e.g. 5000), then closes its
   listener, finishes in-flight requests and running jobs, and exits 0. Give
   it time: `terminationGracePeriodSeconds`, `kill_timeout`, `TimeoutStopSec`
   or `stop_grace_period` of 30 s.
6. **Contract in a later deploy.** Once no running version uses the
   deprecated column, a later migration may drop it.

## Compatibility rules while both versions run

- **Sessions and secrets.** Both versions must accept each other's sessions:
  same `PLEDGE_SESSION_SECRET`, or rotate with `pledge auth rotate-secret`
  (the old secret stays in `PLEDGE_SESSION_PREVIOUS_SECRETS`).
- **Jobs.** A job enqueued by the new version may be picked up by the old
  one. Add a new job name for a changed payload instead of changing an old
  one; remove the old handler one deploy later.
- **Actions and forms.** A page rendered by the old version may post to the
  new one. Keep action names and input fields compatible for one deploy.
- **Static assets.** Client bundles are content-hashed; keep the previous
  build's assets reachable (a shared CDN or both versions serving) until the
  old instances are gone.

## Rolling back

Roll back to the previous image, or on one machine with `pledge release
rollback`; the expand-only schema is still compatible
with it. Never roll back a contract migration — restore from backup instead
([backups.md](backups.md)).
