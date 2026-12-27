---
"pledgestack": patch
"pledgestack-deploy": minor
"pledgestack-adapters": patch
"pledgestack-bundler-pledgepack": patch
"pledgestack-bundler-vite": patch
---

CLI, deploy and adapter fixes:

- `pledge deploy` in strict mode now verifies the SBOM signature of the build that actually ships: the check runs between deploy's build and the upload (new `afterBuild` option on `deploy()`).
- `pledge start --reload`: a pointer change (new release or rollback) made while a switch is in flight is picked up once the switch completes, instead of being lost.
- A plain `pledge start` serving a release records it (pid-checked, removed on exit), so `pledge build --release` pruning no longer deletes the release it is serving.
- The pledgepack binary resolver also finds source-built binaries in `target/release` and `target/debug`.
- `pledge init` adds `pledgestack` to `dependencies` (not `devDependencies`), so the generated Dockerfile's production prune keeps it.
- Vite adapter: escaped the dots in the entry filters, so `app/head.ts` and `app/feed.ts` are no longer mistaken for `.d.ts` files.
- PledgePack dev server: respawned children get an `'error'` listener; a respawn that fails to launch is reported and counted as a crash instead of crashing `pledge dev`.
- Lambda adapter: the stage prefix is stripped only for HTTP API v2 events on the default execute-api domain; REST v1 paths (e.g. `/v1/users` on stage `v1`) are left intact.
- `pledge upgrade` reports "react/react-dom updated to v19" when it upgraded them (it used to say "already at v19"), and no longer treats `^18.19.0` as React 19.
