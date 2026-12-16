# Releases and support windows (ROADMAP goal 87)

PledgeStack is pre-1.0. All core packages share one version through the
`fixed` group in `.changeset/config.json`; `pledgestack-rss`, `pledgestack-mdx`
and `pledgestack-content` are experimental and released outside that group,
and `create-pledge-app` versions independently on its own npm line
(`scripts/check-release.mjs` enforces both).

## Channels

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
- Every package is published with npm provenance (`NPM_CONFIG_PROVENANCE` in
  `.github/workflows/release.yml`), so `npm audit signatures` can verify the
  tarball was built by this repository's CI.

## Status

The channel policy above is decided; running it needs published releases,
which are made by maintainers from CI, not from a development checkout.
Remaining: support selecting a channel in `pledge upgrade`, create the `canary` and `lts` dist-tags on the first publish and
schedule the weekly canary workflow.
