# Deploy targets (ROADMAP-2 goal 188)

Self-hosting comes first (VISION.md). `pledge deploy init --target <t>` writes
a template for each target; all of them start the same Node server
(`pledge start`), which stops cleanly on SIGTERM. Where the platform has such
settings, the template points liveness at `/health` and readiness at `/ready`,
and allows 30 s for the graceful shutdown.

| Target | Files | Smoke test (`scripts/deploy-targets-smoke.mjs`) |
|---|---|---|
| `node` | `deploy/<app>.service` (systemd: dynamic user, read-only system, no capabilities, syscall filter) | runs the unit's `ExecStart` on a built starter: `/health`, `/ready`, `/` answer 200; SIGTERM stops it |
| `procfile` | `Procfile` (Heroku-style buildpacks, Dokku, Scalingo, …) | runs the `web:` command with `$PORT` |
| `render` | `render.yaml` Blueprint | runs `startCommand` with `$PORT` and checks `healthCheckPath` |
| `docker` | `Dockerfile`, `docker-compose.yml`, `.dockerignore` (hardened, goal 181) | `pledge docker check`; building and running the image needs the base images locally (`PLEDGE_DOCKER_TESTS=1`) |
| `fly` | `fly.toml` + the Docker files | checks `fly.toml` against the Dockerfile (port, SIGTERM, rolling deploy, check on `/ready`); deploying needs a Fly.io account |
| `helm` | `deploy/helm/<app>/` chart (Deployment, Service, PodDisruptionBudget) | checks the rendered hardening (non-root, read-only root fs, no capabilities, RuntimeDefault seccomp, probes); installing needs a cluster |

Run it with the pledgepack binary:

```sh
pnpm build:packages
PLEDGEPACK_BINARY=/path/to/pledge node scripts/deploy-targets-smoke.mjs
```

Edge runtimes are not a target yet: see [edge-decision.md](edge-decision.md).

An app that keeps files (`fs:write:./data` in `pledge.config.ts`) gets a volume for
that folder in `docker-compose.yml`. The systemd unit gives it `/var/lib/<app>`;
its first lines say how. For `fly`, `render` and `helm`, add a disk yourself, or
use Postgres and object storage: SQLite and local uploads suit one instance.

After deploying, follow [zero-downtime.md](zero-downtime.md) for releases and
[backups.md](backups.md) for the database.
