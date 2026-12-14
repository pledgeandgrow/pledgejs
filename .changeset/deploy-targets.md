---
"pledgestack": minor
"pledgestack-server": minor
---

Deploy targets (ROADMAP-2 goal 188): `pledge deploy init --target node|docker|procfile|render|fly|helm [--force]` writes a hardened systemd unit, the distroless Docker files, a Procfile, a Render Blueprint, a fly.toml or a Helm chart (non-root, read-only root filesystem, no capabilities, `/health` + `/ready` probes, SIGTERM with a 30 s grace period). `shutdownNodeServer(server)` in `pledgestack-server` starts the same graceful shutdown as SIGTERM for one server (rolling deploys, tests).
