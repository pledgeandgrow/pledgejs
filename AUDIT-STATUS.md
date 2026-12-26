# PledgeJS — Audit status

This file holds no figures (ROADMAP goals 14 and 20). Every number that used to
be typed here is generated, so nothing in it can drift from a command:

- **Status page (generated):** [docs/status/STATUS.md](docs/status/STATUS.md) —
  command results, test counts, coverage per package, packages, known
  limitations. Regenerate with `node scripts/verify-all.mjs && node scripts/gen-status.mjs`;
  CI runs `node scripts/gen-status.mjs --check`.
- **Goals and open work:** [ROADMAP.md](ROADMAP.md) and its continuations
  [2](ROADMAP-2.md), [3](ROADMAP-3.md), [4](ROADMAP-4.md) and
  [5](ROADMAP-5.md) — a goal is `[x]` only with a named test or command.
- **Security register:** [docs/SECURITY-100.md](docs/SECURITY-100.md) — checked by
  `scripts/check-security-tests.mjs`.
- **Exploit classes:** [docs/security.md](docs/security.md) — checked by
  `scripts/check-exploit-table.mjs`.
- **Release mode:** 0.x pre-1.0 releases of `pledgestack` and
  `create-pledge-app`, each on its own version line; see
  [docs/releasing.md](docs/releasing.md).

Historical audit logs: [docs/archive/](docs/archive/).
