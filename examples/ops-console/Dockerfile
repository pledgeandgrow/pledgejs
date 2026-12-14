# Ops console image. Started from `pledge docker` output (hardened: distroless,
# non-root, code owned by root, read-only root fs) and adapted for an app that
# lives inside the PledgeStack monorepo (FRICTION.md F-03):
#   - the build context is the REPOSITORY ROOT (workspace packages + lockfile);
#   - `pnpm deploy` produces a self-contained production node_modules;
#   - the SQLite database lives on a volume at /app/data (the only writable
#     path besides /tmp; `fs:write:./data` in pledge.config.ts).
#
# Build:  docker build -f examples/ops-console/Dockerfile -t ops-console .
# Run:    docker compose -f examples/ops-console/docker-compose.yml up
#
# NOT VERIFIED: no image was built for the case study (it would download base
# images). `pledge docker check` passes on this file and the compose file.

# ── Build stage: full toolchain, never shipped ─────────────────────────────
FROM node:22-bookworm-slim AS builder
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
# pledgepack comes from the root devDependency (or set PLEDGEPACK_BINARY).
RUN pnpm build:packages
ENV NODE_ENV=production
RUN cd examples/ops-console && node node_modules/pledgestack/dist/bin.js build
# A standalone copy with production dependencies only (workspace packages injected).
RUN pnpm --filter ops-console deploy --prod /out \
 && cp -r examples/ops-console/.pledge /out/.pledge

# ── Runtime: distroless Node, non-root, no shell ──────────────────────────
FROM gcr.io/distroless/nodejs22-debian12:nonroot AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV OPS_DB_PATH=data/ops.sqlite
# Writable only under /tmp (tmpfs) and the data volume when the root fs is read-only.
ENV PLEDGE_MAINTENANCE_FILE=/tmp/pledge-maintenance.json
# Files stay owned by root: the app user can read but never modify its code.
COPY --from=builder /out ./
USER 65532:65532
VOLUME ["/app/data"]
EXPOSE 3000
# Readiness includes the database (the framework's /health is liveness only).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:3000/api/readyz').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# The image's entrypoint is node; pledge start applies the Node permission sandbox.
CMD ["node_modules/pledgestack/dist/bin.js","start","--port","3000","--hostname","0.0.0.0"]
