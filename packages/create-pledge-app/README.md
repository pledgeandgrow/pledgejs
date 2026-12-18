<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/pledgeandgrow/pledgejs/main/docs/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/pledgeandgrow/pledgejs/main/docs/assets/logo-light.svg" alt="PledgeStack" width="80" height="80">
</picture>

# create-pledge-app

**The fastest way to start a PledgeStack app.**

Pick a starter and get a working, hardened app: file-based routing,<br>
server rendering, API routes and security defaults, ready for `pledge dev`.

[![npm](https://img.shields.io/npm/v/create-pledge-app?color=111&label=npm)](https://www.npmjs.com/package/create-pledge-app)
[![CI](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml/badge.svg)](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-111)](https://github.com/pledgeandgrow/pledgejs/blob/main/LICENSE)

[Documentation](https://github.com/pledgeandgrow/pledgejs#readme) · [Tutorial](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/tutorial/admin-dashboard.md) · [Security](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/security-overview.md)

</div>

[PledgeStack](https://github.com/pledgeandgrow/pledgejs) is the full-stack TypeScript framework, hardened by default, for apps with a login.

## Usage

```bash
npm create pledge-app@latest
# or
pnpm create pledge-app
yarn create pledge-app
bun create pledge-app
```

Answer the prompts (project name, template, install now?), or pass everything
on the command line:

```bash
npm create pledge-app@latest my-shop -- --template ecommerce --yes
npx create-pledge-app . --template api      # into the current, empty directory
```

(`pledge create` was removed from the main CLI in 0.3; use this package.)

### Options

| Option | Description |
|---|---|
| `-t, --template <name>` | Starter to use (see below) |
| `--use-pnpm` / `--use-npm` / `--use-yarn` / `--use-bun` | Package manager for the install and the printed commands. Default: the one that ran `create`, else pnpm when it is installed, else npm |
| `--install` / `--no-install` | Install dependencies without asking, or skip it |
| `--no-git` | Don't initialise a git repository (default: `git init` plus a first commit, skipped inside an existing repository) |
| `-y, --yes` | Use the defaults for everything not given. Also the behaviour without an interactive terminal (CI) |
| `-f, --framework react` | Accepted for compatibility; React is the only framework |
| `-v, --version` / `-h, --help` | Print the version / the help |

Unknown options and template names are refused with the list of valid ones,
so a typo can't silently become the project name.

## Templates

- **default**: starter app with pages, a blog, an API route and a dark theme
- **blog**: blog with static generation and dynamic routes, rendered as plain HTML (`render: 'html'`) with one sprout for the share button
- **api**: REST API with CRUD routes
- **saas**: marketing page with pricing, features, testimonials and sessions
- **portfolio**: personal portfolio with projects showcase and contact
- **dashboard**: admin app with an orders table, forms, roles, refunds and an audit log
- **ecommerce**: catalog, cart, checkout, payment webhooks and admin
- **portal**: client portal with per-client projects, invites, uploads and signed downloads
- **admin**: users, roles, tenants, audit log, settings, jobs and notifications

`dashboard`, `ecommerce`, `portal` and `admin` are built on `pledgestack/kit`
and store data with `node:sqlite`, so they need Node 22.13 or newer.

## What gets generated

- `app/`, `public/`, `pledge.config.ts`: the chosen template
- `package.json`: `pledgestack` resolved from the npm registry, with the
  `pledgepack` range that `pledgestack` release declares, so both use the same
  bundler binary. The dist-tag follows the scaffolder's own release channel
  (an rc build resolves `rc`, falling back to `latest`); offline, both fall
  back to `latest`. The registry is the one your package manager is configured
  for (`npm_config_registry`), with an 8 s timeout.
- `tsconfig.json`, `.gitignore`, `README.md`
- `.env.example`: every environment variable the template reads, documented
  (templates that read none get no file)
- `.env.development.local`: random development secrets for the starters that
  need one to run (`saas`, `ecommerce`, `portal`). Only `pledge dev` loads
  this file, and it is git-ignored, so the values never reach production.
- `pnpm-workspace.yaml`: pre-approves the `pledgepack`/`esbuild` build scripts
  (`allowBuilds` for pnpm 11, `onlyBuiltDependencies` for pnpm 10) so the
  native binary's postinstall runs without a manual `approve-builds`. With
  `--use-bun`, `trustedDependencies` in `package.json` does the same.
- `public/.well-known/security.txt` gets an `Expires` date one year out.

Template files are checked against a sha256 manifest shipped in the package
before they are copied; a modified template aborts scaffolding.

## React only

React is PledgeStack's only UI framework: pages render with React by default,
or as plain HTML through `pledgestack-html` (`render: 'html'`, used by the
`blog` template) with React only in sprouts. The Vue, Solid and Svelte starters and the
`pledge` template (React + Rust backend via `.psx`) were removed in 0.3;
`--framework vue|solid|svelte` and `--template pledge` exit with a migration
message. Apps on those stacks can stay on create-pledge-app 0.1 /
pledgestack 0.2.x.

## Development

```bash
pnpm build   # Compile TypeScript and regenerate the template manifest
pnpm dev     # Watch mode
```
