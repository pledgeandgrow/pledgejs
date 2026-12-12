---
"pledgestack": minor
---

`pledge docker` generates a hardened image (ROADMAP-2 goal 181): a distroless Node runtime (`gcr.io/distroless/nodejs22-debian12:nonroot`, no shell or package manager) running as uid 65532 with root-owned app files, dev dependencies pruned, an exec-form healthcheck through the image's own Node, and an exec-form `pledge start` (signals reach the app, so graceful shutdown works). `pledge docker compose` runs it with `read_only: true`, a `noexec` `/tmp` tmpfs, `cap_drop: [ALL]` and `no-new-privileges`. New `pledge docker check` statically checks `Dockerfile` and the compose file for these properties. A custom `startCommand` (a shell string) uses the alpine runtime as a non-root user. The builder stage now enables Corepack, so pnpm/yarn installs work.
