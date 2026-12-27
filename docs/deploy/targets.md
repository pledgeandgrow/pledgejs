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

## Vercel

The whole app runs there: pages rendered per request, API routes, server
actions, middleware and streaming. The server of `pledge start` becomes one
Vercel Function on Node.js, and scripts, styles and the files of `public/` come
from Vercel's CDN. There are two ways:

- **From this computer:** `npx vercel login` once, then
  `pledge deploy --target vercel`. `--dry-run` only writes `.vercel/output`.
- **From Git:** import the repository on Vercel. The framework preset is
  "Other" and the build command `pledge build`; leave the output directory
  empty. `pledge build` sees that it runs on Vercel and writes
  `.vercel/output` itself, so each push deploys.

Before the first visit, set the app's variables in the project settings on
Vercel (Environment Variables): `PLEDGE_SECRET`, and what `.env.example` lists.
`.env` files are never uploaded. The deploy names what to set.

| Setting | On Vercel |
|---|---|
| `siteUrl` | Not needed when the project has a domain: production uses it. A preview uses its own address, so its forms work |
| `allowedHosts` | The deployment's own names are added. Add further domains yourself |
| `trustedProxies` | Set for you: Vercel overwrites the address headers a visitor sends |
| `rateLimit` | Each function instance counts alone. Use a shared store such as `sqlRateLimitStore`, or say `allowPerProcessStore: true` |
| `geoRestriction` | With `countryHeader: 'x-vercel-ip-country'`. Files then come from the function too, not from the CDN |

What does not work there, and what the deploy says about it:

- **WebSockets** (`app/ws/`): it stops. Host the app with Docker instead.
- **Files on disk** (`fs:write:./data`, SQLite, local uploads): it warns.
  Vercel keeps no files; use a hosted database and file storage.
- **Request bodies over 4.5 MB**: Vercel refuses them.
- **Node's file sandbox** (`pledge start` runs with `--permission`): Vercel
  starts the process itself. The function's own files are read-only, and the
  network rules of your capabilities still apply.
- **Resized images after a deploy from Windows or macOS**: the image library
  installed there is not the one for Linux, so images are sent as they are.
  Deploy from Git to have them resized.

An app that needs no server is uploaded as static files, without a function.
`--force` does that for any app and leaves out what needs the server.

`node scripts/vercel-output-e2e.mjs <app>` serves `.vercel/output` the way
Vercel does, from a copy outside the project; `scripts/new-app-check.mjs` runs
it for every starter. It is not Vercel itself: try a preview deployment first.

An app that keeps files (`fs:write:./data` in `pledge.config.ts`) gets a volume for
that folder in `docker-compose.yml`. The systemd unit gives it `/var/lib/<app>`;
its first lines say how. For `fly`, `render` and `helm`, add a disk yourself, or
use Postgres and object storage: SQLite and local uploads suit one instance.

After deploying, follow [zero-downtime.md](zero-downtime.md) for releases and
[backups.md](backups.md) for the database.
