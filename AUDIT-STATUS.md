# PledgeStack — Audit status

This file holds no figures (ROADMAP goals 14 and 20). Every number that used to
be typed here is generated, so nothing in it can drift from a command:

- **Status page (generated):** [docs/status/STATUS.md](docs/status/STATUS.md) —
  command results, test counts, coverage per package, packages, known
  limitations. Regenerate with `node scripts/verify-all.mjs && node scripts/gen-status.mjs`;
  CI runs `node scripts/gen-status.mjs --check`.
- **Goals and open work:** [ROADMAP.md](ROADMAP.md) — a goal is `[x]` only with a
  named test or command.
- **Security register:** [docs/SECURITY-100.md](docs/SECURITY-100.md) — checked by
  `scripts/check-security-tests.mjs`.
- **Exploit classes:** [docs/security.md](docs/security.md) — checked by
  `scripts/check-exploit-table.mjs`.
- **Release mode:** one mode — 0.x pre-1.0 releases from the `fixed` changeset
  group in `.changeset/config.json`; channels are described in
  [docs/releasing.md](docs/releasing.md).

Historical audit logs: [docs/archive/](docs/archive/).
