<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/pledgeandgrow/pledgejs/main/docs/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/pledgeandgrow/pledgejs/main/docs/assets/logo-light.svg" alt="PledgeJS" width="80" height="80">
</picture>

# pledgestack

**The full-stack TypeScript framework, hardened by default.**

For apps with a login: admin dashboards, client portals and shops.<br>
Auth, permissions, CSRF, bot-proof forms, encrypted personal data and an audit log are built in.

[![npm](https://img.shields.io/npm/v/pledgestack?color=111&label=npm)](https://www.npmjs.com/package/pledgestack)
[![CI](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml/badge.svg)](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-111)](https://github.com/pledgeandgrow/pledgejs/blob/main/LICENSE)

[Documentation](https://github.com/pledgeandgrow/pledgejs#readme) · [Tutorial](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/tutorial/admin-dashboard.md) · [Security](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/security-overview.md)

</div>

This is the main package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs): the whole framework and the `pledge` command. Pre-1.0: the API still changes.

- **Exploit classes are removed by the types.** HTML, SQL, redirects and file paths accept only checked values.
- **The build says no.** A secret in client code, a dependency using a capability it wasn't granted, or a page over its JavaScript budget fails `pledge build`.
- **The backend is built in.** Sessions, roles, forms, tables, uploads, jobs, email and multi-tenancy come from `pledgestack/kit`.
- **JavaScript only where you need it.** With `render: 'html'` (a preview), pages are plain HTML and only interactive *sprouts* load code.

## Install

Scaffold a new app:

```bash
npm create pledge-app@latest my-app
```

Or add it to an existing project:

```bash
pnpm add pledgestack react react-dom
```

Requires Node.js >= 20. React and React DOM (>= 19) are peer dependencies. The package is ESM only.

## Usage

`pledge.config.ts` in the project root:

```ts
import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  rsc: true,
  tailwind: true,
  bundler: 'pledgepack',
  // App code may use the database and env; outbound fetch needs net:<host>.
  capabilities: { defaultApp: ['db', 'env'] },
  // `pledge start` refuses to run without a shared rate-limit store, unless
  // you say the app is a single instance.
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
```

Routes live in `app/`. `app/page.tsx` serves `/`, and `app/api/health/route.ts` serves `/api/health`:

```ts
export async function GET() {
  return Response.json({ ok: true });
}
```

Run it:

```bash
npx pledge dev
npx pledge build && npx pledge start
```

## API

### CLI

The binary is `pledge`. `pledge --help` lists these commands:

| Command | What it does |
|---------|--------------|
| `pledge init` | Adds PledgeJS to an existing project (detects Next.js, Vite, CRA). `--force`, `--skip-install`. |
| `pledge dev` | Starts the development server. `-p, --port`, `-H, --hostname`, `--https` (self-signed certificate made at startup). |
| `pledge build` | Builds for production with PledgePack and writes an integrity record of the output. `--release` builds into a fresh release folder and switches to it once the build succeeds. |
| `pledge start` | Starts the production Node server. `-p, --port`, `-H, --hostname`. `--verify` refuses to serve a changed build; `--sandbox` runs it under Landlock (Linux); `--reload [--workers <n>]` switches to each new release without dropping a request; `--profile [--seconds <n>]` writes a flame graph. |
| `pledge release` | `status`, `rollback` or `prune` for releases made with `build --release`. |
| `pledge egress` | Lists the hosts `pledge dev` saw the app reach that the config does not allow. `--write` approves them in `pledge.egress.json`; `--json`. |
| `pledge add` | `add list` prints the add-on catalog: every `pledgestack/<subpath>` by category, and the generators. Runs generators: `add resource <name> [field:type...]`, `add auth [role...]`, `add payments [stripe\|generic]`. Keeps existing files unless you pass `--force`. `--dry-run`. |
| `pledge verify` | Rebuilds into a sibling directory and compares the result byte for byte with the build output. `--dist <dir>` compares another directory; `--keep` keeps the rebuild. |
| `pledge routes` | Lists every page, API route and layout with its file and params. `--json`. |
| `pledge seo` | Checks a running copy of the site as a search engine would. `--url`, `--remote`, `--strict`, `--json`. |
| `pledge doctor` | Diagnoses common issues. `--production` adds production checks; `--fix` applies safe fixes; `--json`. |
| `pledge support` | Writes `pledge-support.json`, a file about the project to attach to a bug report, without values of settings or environment variables. `-o, --output`. |
| `pledge upgrade` | Checks for a newer version, updates `package.json`, applies config codemods and installs. `--check`, `--skip-codemods`, `--skip-install`, `--force`. `--security` installs fixes for known advisories. |
| `pledge deploy` | Deploys to an optional managed platform: `--target vercel` (the whole app), `--target cloudflare\|netlify` (static sites), `--dry-run`. `pledge deploy init --target node\|docker\|procfile\|render\|fly\|helm` writes self-hosting templates. |
| `pledge docker` | Generates a `Dockerfile`. `pledge docker compose` and `pledge docker ignore` generate `docker-compose.yml` and `.dockerignore`; `pledge docker check` runs static hardening checks on them. |
| `pledge auth rotate-secret` | Generates a new session secret and prints a rotation recipe. `--revoke-all`. |
| `pledge sessions revoke` | Incident response: revokes sessions in the shared store. `--all` or `--user <id>`. |
| `pledge maintenance` | Incident response: `on [--message <text>]`, `off`, `status` for a 503 maintenance page on every instance. |
| `pledge codemod <name> [path]` | Runs a code transformation. Run without a name to list them. `--dry-run`. |
| `pledge clean` | Removes generated files (`.pledge`, `.pledge-cache`) and tool caches, including pledgepack's cache shared by all your projects. |
| `pledge typecheck` | Runs `tsc --noEmit`. |
| `pledge typegen` | Writes the typed-routes declaration (`.pledge/__pledge_route_types.d.ts`) without building. See `docs/guides/typed-routes.md`. |
| `pledge audit` | Lists security escape hatches and exits 1 if any lacks a `// SAFETY:` comment. `--json`; `--diff <ref> [--markdown]` shows only what changed since a git ref. `audit capabilities` shows what your dependencies can do (`--check` for CI); `audit verify-log <file>` checks an audit log hash chain. |
| `pledge qualify` | Prints JSON evidence that each security rule holds. `--run` executes the tests. `--no-js [--url <address>]` checks that every page of a running app works without JavaScript. |
| `pledge probe` | Attacks a running copy of your own app (sign-in, CSRF, redirects, file access, SSRF, headers) and reports what gives way. `--url`, `--remote`, `--only <checks>`, `--json`, `--sarif <file>`. |
| `pledge onion` | `torrc` prints the Tor configuration for an onion service; `check` fails when a page loads anything from a clearnet host. See `docs/onion.md`. |
| `pledge report` | Writes the compliance report: access control, personal data, data flows, network, dependencies and the build. `--strict`, `--diff <ref>`, `report attest`, `report verify`; `report build` writes the build report (client JS per route, the files each route loads, size history across builds). |
| `pledge privacy` | Writes the privacy manifest: every personal field and every host the app may contact. `--check` fails on gaps. |

Global options: `--version`, `-h, --help`, `-v, --verbose`. `pledge <command> --help` lists every option of one command; the [CLI reference](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/cli.md) has them all.

Codemods include `next-to-pledge` and the other Next.js migrations, `react-only-config`, and `retire-vite`.

### Subpath exports

| Import | Contents |
|--------|----------|
| `pledgestack` | `defineConfig`, config loading, core router and shared types |
| `pledgestack/config` | `defineConfig` and config types only, without loading the CLI (safe to import from app code) |
| `pledgestack/html` | The page renderer for `render: 'html'`; `pledgestack/html/jsx-runtime` and `pledgestack/html/jsx-dev-runtime` are its JSX runtimes |
| `pledgestack/server` | Server runtime |
| `pledgestack/client` | Client runtime and hydration; `sprout()` for React sprouts |
| `pledgestack/sprout` | Sprouts without React: `vanillaSprout()`, `registerSproutAdapter()`, `html` |
| `pledgestack/auth` | Sessions and auth |
| `pledgestack/state` | State management |
| `pledgestack/api` | API route helpers |
| `pledgestack/a11y` | Accessibility helpers |
| `pledgestack/overlay` | Dev error overlay |
| `pledgestack/seo` | SEO metadata |
| `pledgestack/image` | Image component and optimization |
| `pledgestack/font` | Font loading |
| `pledgestack/og` | Open Graph image generation |
| `pledgestack/sitemap` | Sitemap generation |
| `pledgestack/ws` | WebSockets |
| `pledgestack/adapters` | Deployment adapters (edge and serverless platforms) |
| `pledgestack/privacy` | Privacy and PII helpers |
| `pledgestack/server-only` | Marks a module as server only |
| `pledgestack/kit` | App toolkit: schemas, permissions, actions, tables, jobs, audit log, uploads, webhooks, money |
| `pledgestack/kit/react` | Toolkit React components (`Form`, `DataTable`, notification bell) |
| `pledgestack/kit/chart` | Toolkit chart components |
| `pledgestack/kit/guard-fields` | The guard of a hardened form as a vanilla sprout (no React) |
| `pledgestack/secret` | Secret values that cannot be logged, serialised or sent to the client |
| `pledgestack/ui` | Server-rendered components for the HTML renderer (styles: `pledgestack/ui.css`) |
| `pledgestack/mdx` | MDX plugin (experimental) |
| `pledgestack/content` | Typed Markdown/MDX content collections (experimental) |
| `pledgestack/eslint-plugin` | ESLint 9 rules for PledgeJS apps (needs `eslint`) |

## Notes

- `render` selects how pages render on the server: `'react'` (default; React SSR, optionally with Server Components via `rsc`) or `'html'` (PledgeJS's own renderer: pages ship no JavaScript of their own and only sprouts, React or plain DOM code, run in the browser; implies `rsc: false`). `framework` accepts only `'react'`.
- `bundler` accepts `'pledgepack'` or `'vite'`. PledgePack is the only production bundler. Vite is a dev-only fallback until 2027-06-30: `pledge build` refuses it. Run `pledge codemod retire-vite` to move off it ([guide](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/guides/retire-vite.md)).
- Node (`pledge start`) and Docker (`pledge docker`) are the first-class deploy targets. Vercel is an optional `pledge deploy` target for the whole app, Cloudflare and Netlify for static sites.
- `pledgestack` is the only framework package on npm (with `create-pledge-app` and the `pledgepack` bundler): everything above ships inside it, so there is nothing else to install.
- Security model: [docs/security.md](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/security.md).

## License

MIT
