# Releases and support windows (ROADMAP goal 87)

PledgeJS is pre-1.0. Two packages are published from this repository:
`pledgestack`, which bundles every other workspace package and exposes the
app-facing ones as subpaths (`pledgestack/kit`, `pledgestack/ui`, ...), and
`create-pledge-app`, which versions independently on its own npm line. Every
other package is `"private": true`, and a changeset may only name those two
(`scripts/check-release.mjs` enforces both). The bundler, `pledgepack`, is
released from its own repository.

## Channels

Only `stable` (`latest`) exists today, without a fixed cadence, and security
fixes go to the latest 0.x line only ([SECURITY.md](../SECURITY.md)). The table
is the policy to reach; see [Status](#status).

| Channel | npm dist-tag | Cadence | Who it is for | Support window |
|---|---|---|---|---|
| `canary` | `canary` | weekly, from `main` | trying upcoming changes | none: replaced by the next canary |
| `stable` | `latest` | monthly | most apps | security fixes until the next stable + 30 days |
| `lts` | `lts` | one stable line per 6 months is promoted | apps holding personal or payment data that upgrade slowly | security fixes for 12 months after promotion |

Rules:

- A security fix ships to `stable` and every supported `lts` line at the same
  time, with an advisory (see [SECURITY.md](../SECURITY.md)).
- Every breaking change ships a codemod that `pledge upgrade` applies, with a
  fixture test (`packages/cli/src/commands/codemod-fixtures.test.ts`).
- Every package is published with npm provenance (`PNPM_CONFIG_PROVENANCE` in
  `.github/workflows/release.yml`, which pnpm 11 reads), so `npm audit signatures` can verify the
  tarball was built by this repository's CI.

## Cutting a release

1. `pnpm version-packages` bumps the versions and folds the waiting changesets
   into each `CHANGELOG.md`. It also updates `PLEDGE_VERSION`, the lockfile, the
   status page and the release notes (`docs/releases/`). Write the one-line
   summary of the release in `docs/releases/releases.json`.
2. Commit and push to `main`.
3. `.github/workflows/release.yml` runs the full gate, publishes the versions
   npm does not have yet, pushes the tags and creates the GitHub releases.

There is no version PR. While changesets are waiting, the workflow publishes
nothing and says so in its run summary. It needs the `NPM_TOKEN` secret.

## Status

The channel policy above is decided but not running. Releases go out from CI
under `latest`. Remaining: choosing a channel in `pledge upgrade`, the `canary`
and `lts` dist-tags, and the weekly canary workflow.
