# AGENTS.md

Guidance for agentic coding tools working in this repo.

## Repo layout

PledgeJS (npm name `pledgestack`) is a pnpm monorepo for a React-only full-stack framework
(file-based routing, SSR/SSG/ISR, RSC, API routes, server actions). Pages
render with React on the server (`render: 'react'`, the default) or with the
framework's own TSX-to-HTML renderer (`render: 'html'`, `pledgestack-html`),
where React runs only in sprouts (`*.sprout.tsx`, the interactive parts).
Design: `docs/design/html-renderer-and-sprouts.md`. The runtime is plain
TypeScript; the only native piece is the external PledgePack bundler binary.

- `packages/cli` — the published `pledgestack` package (the `pledge` binary).
  The workspace packages it needs are bundled into it via esbuild
  (`packages/cli/scripts/build.mjs`), so it works on its own. esbuild and
  Vite are not runtime dependencies: both stay external, and the CLI must
  start without them (the `vite` adapter loads Vite from the app, which has
  to install it). `pnpm check:release` fails when a shipped file imports an
  undeclared package at load time.
- `packages/*` — the library packages (server, core, client, shared, bundlers,
  renderer-react, html, kit, ui, secret, integrations, eslint plugin). They
  are all `"private": true` and never published: apps import the add-ons as
  subpaths of `pledgestack`, such as `pledgestack/kit`. Only `pledgestack` and
  `create-pledge-app` go to npm (see "Versioning & releasing"). Each library's `build`
  is `tsc --build` (declarations only) + `scripts/bundle-package.mjs` (esbuild ESM).
- `packages/create-pledge-app/templates/` — the 9 scaffolded React app
  templates (`TEMPLATES` in `create-pledge-app/src/index.ts`); there is currently no top-level
  `apps/` directory (the `apps/*` pnpm-workspace glob exists for when one is
  added).
- `examples/ops-console` — the case-study app; `site/` — the documentation
  site, built from the Markdown in `docs/`.
- `scripts/` — repo tooling (e.g. `typecheck-workspace.mjs`).
- `api/` — the committed public API report. After changing a public function
  or type, run `node scripts/api-report.mjs --update`.
- `types/optional-deps.d.ts` — ambient module declarations for optional runtime
  integrations (see "Optional dependencies" below).

## Verified commands

Run from the repo root. Requires Node >= 22.13 (pnpm 11 needs it) and pnpm 11.13.1 (Corepack:
`corepack enable && corepack prepare pnpm@11.13.1 --activate`).

| Command | What it does |
| --- | --- |
| `pnpm install` | Install the workspace. |
| `pnpm typecheck` | Typecheck all packages (via `scripts/typecheck-workspace.mjs`). Requires `pnpm build:packages` first — composite project references resolve cross-package imports to `dist/*.d.ts` (TS6305 on a clean checkout). Should report "No type errors". |
| `pnpm test` | Run the Vitest suite except the slow files in `test/slow-tests.json` (`scripts/test-loop.mjs`; fails when an unlisted file takes over 5 s; CI also holds the run to 75 s, up to 1.5x more on a slow runner). |
| `pnpm test:slow` | Run only the slow test files. `pnpm test:coverage` runs everything. |
| `pnpm lint` | Build the local ESLint plugin, then run ESLint on the repo. |
| `pnpm build:packages` | Run `build` in every package under `packages/` (the CLI bundle is `packages/cli/dist/bin.js`). |
| `pnpm build` | Run `pledge build` for the app in the cwd. |

To build + test from scratch:

```bash
pnpm install
pnpm build:packages   # produces packages/cli/dist/bin.js
pnpm typecheck
pnpm lint
pnpm test
```

`pnpm build` shells out to `packages/cli/dist/bin.js`,
so it needs `pnpm build:packages` to have run first.

## Linting

ESLint uses `eslint.config.mjs` (flat config). It registers the local plugin
`pledgestack-eslint-plugin` from `packages/eslint-plugin-pledge/dist`, so
`pnpm lint` builds that package first (incremental `tsc --build`).

The plugin enforces framework conventions (default export in `page.tsx`/
`layout.tsx`, no `use client` in server files, no `eval`/secret leaks in client
components, SSRF hints). Warnings fail CI too (`pnpm lint` passes `--max-warnings 0`). If you hit a
legitimate rule violation (e.g. a deliberate `\x00` sentinel regex), add a
targeted `// eslint-disable-next-line <rule> -- reason` comment rather than
weakening the config.

## Versioning & releasing

Versioning uses [Changesets](https://github.com/changesets/changesets)
(`@changesets/cli` is a root devDep, config in `.changeset/config.json`).

**Policy:** two packages are published from here, `pledgestack` (`0.6.x`) and
`create-pledge-app` (`0.4.x`). Each has its own version line (`fixed` in
`.changeset/config.json` is empty; `scripts/check-release.mjs` lists
`create-pledge-app` as `INDEPENDENT`). Never hand-bump versions, and never add
either package to `ignore`. A new package is `"private": true` and reaches apps
as a `pledgestack` subpath. A changeset may only name the two published
packages: a change in `packages/kit` is a `pledgestack` change.
The repo is in normal (non-prerelease) mode: versions are `0.x.y`, published
under the `latest` dist-tag. `pnpm check:release`
(`scripts/check-release.mjs`) enforces that nothing else is public, metadata, versions, READMEs/CHANGELOGs,
declared workspace dependencies and (with `--dist`) that built entry points exist
and that shipped files import no undeclared package at load time (React is a
known, listed exception for now).

Release flow:

1. Add a changeset describing your change: `pnpm changeset`. Start with
   `**Breaking:**` when it can break an app: the release notes are made from
   these files.
2. Push to `main`: `.github/workflows/release.yml` runs the full gate. While
   changesets are waiting it publishes nothing.
3. To release, run `pnpm version-packages` (it also rewrites the status page and
   the release notes), commit and push to `main`: the
   workflow publishes the new versions to npm (`pnpm release`). There is no
   version PR. Agents must not run `npm publish` / `changeset publish` locally,
   and push a version bump only when the maintainer asks for a release.

## Optional runtime dependencies

Some features use optional packages (`sharp` for OG/image rasterization, DB
drivers, `redis`/`ioredis` for shared session stores). `sharp` is an
`optionalDependencies` entry of `pledgestack`. The others are intentionally
NOT declared as dependencies/peer deps — declaring them (even as
`peerDependenciesMeta optional`) makes pnpm auto-install heavy natives.
All are dynamically `import()`ed only when the feature is used, and
`types/optional-deps.d.ts` provides ambient `declare module` declarations so
`pnpm typecheck` passes without them installed.

## PledgePack integration

`pledgestack-bundler-pledgepack` adapts the external `pledgepack` bundler binary.
Contract: `docs/CONTRACT.md` and `docs/CONNECTION.md` in the sibling pledgepack
repo, extended by `../CONTRACT-V3.md`.

- The dev-server transform fetch uses the configured host
  (`config.pledgepack.devServer.host`), not hardcoded `localhost` — this is what
  makes `--hostname 0.0.0.0` (`-H`) / LAN dev work.
- Single-file transforms (TS/TSX/MDX) live in `packages/server/src/transform.ts`
  (`transformFile`); the pledgepack adapter delegates to it rather than
  duplicating the logic.
- The transform result cache is a bounded `BoundedLRUMap` (from
  `pledgestack-shared`) to avoid unbounded growth in dev.
- Keep the `pledgepack` dependency range identical across `package.json`,
  `packages/cli`, `packages/server`, and `packages/bundler-pledgepack`
  (currently `^0.6.1`) — ranges drifted before and
  caused mismatches. Bump all four package.jsons (plus the
  `minimumReleaseAgeExclude` pin in `pnpm-workspace.yaml`) together.
  The runtime floor is separate: `MIN_PLEDGEPACK_VERSION` in
  `binary-resolver.ts` is `0.5.0` (contract v3).
- `PLEDGEPACK_BINARY` env var overrides binary resolution (validated as an
  existing file in `packages/bundler-pledgepack/src/binary-resolver.ts`).
  Use it to test a locally built or handoff pledgepack binary.
- `pledge start` runs the Node.js server. Only `pledge start --static`
  serves through PledgePack's `pledge serve`, a static file server that
  cannot execute route handlers. Either way the route manifest is validated
  first and a corrupt one is refused (`packages/cli/src/commands/start.ts`).
- Bundler policy (1.0): PledgePack is the only supported production bundler.
  `pledge build` refuses `bundler: 'vite'` unless `PLEDGE_ALLOW_VITE_BUILD=1`
  (unsupported escape hatch). The Vite adapter stays supported for
  `pledge dev` and single-file transforms until 2027-06-30 (dev-only; `pledge
  dev` prints a one-time warning). Server build entries are route
  conventions only (`collectServerEntryFiles`) — helpers reach bundles via
  the import graph. Dev-proxy/HMR + watcher contract is pinned by
  `packages/server/src/dev-proxy.test.ts` and `hmr.test.ts`.

## Direction: where the framework is heading

Read this before adding anything native, a new UI runtime, or a new bundler
path. Full reasoning: `VISION.md`, `ROADMAP.md`, `../CONTRACT-V3.md`.

**Done (do not bring back):**

- **0.3: React only, plain TypeScript.** Vue/Solid/Svelte renderers, PSX
  (`framework: 'pledge'`, `.psx`/`.ps`, `config.cargo`, `core/src/psx`,
  `packages/core/native`, `vscode-psx`) are removed. The migration errors in
  `shared/src/config.ts`, `create-pledge-app` and the `pledge codemod`
  transforms are deliberate: keep them, do not "clean them up".
- **2026-12-12: PSX leftovers removed in pledgepack.** It no longer discovers
  `.psx` route files or the `server/*.rs` Rust backend. Manifest `backend`
  is always `[]` and `server_entry` always `null`; `loadManifest` still
  requires them as arrays/nullable, so leave that validation as is.
  SECURITY-100 #79 is closed.

**Fixed decisions:**

- **PledgePack (Rust + Zig) stays the production bundler.** Vite is a
  dev-only fallback until 2027-06-30 (see "PledgePack integration"). Do not
  move policy, manifest or island work onto Vite.
- **No native code inside Node.** No Node-API addons, no FFI, no Rust or
  Zig loaded into the server process. The runtime stays plain TypeScript.

**Next: native route handlers (proposed, `../CONTRACT-V3.md` §9).**

- Next.js 16.5 `route.go` style: `app/**/route.rs` (later `route.zig`) next
  to `route.ts`, compiled by pledgepack into one `pledge-native` executable.
- It runs as a **separate process**. Node stays the front door: middleware,
  CSRF, auth and route `PERMISSIONS` run first, then the request goes over a
  local socket or pipe with a MAC'd `X-Pledge-Ctx` header. Credentials are
  stripped.
- Not in force until both repos accept it in `../CONTRACT-NOTES.md`. Until
  then, do not implement parts of it ad hoc, and do not revive `server/`,
  `#[route]` macros or `.psx` as a shortcut.

## Docker

Do not build from the two Dockerfiles at the root: they are leftovers of an
early version. They start from Node 20, while pnpm 11 needs 22.13, and
`Dockerfile.test` runs `.pledge/server.js`, a file `pledge build` does not
write. No CI job uses them. Apps get a hardened Dockerfile from
`pledge docker`.
