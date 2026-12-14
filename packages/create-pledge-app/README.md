# create-pledge-app

Scaffolds a new PledgeStack React application from a starter template.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs).

## Install

No install needed. Run it through your package manager:

```bash
npm create pledge-app@latest my-app
# or
pnpm create pledge-app my-app
```

Requires Node.js >= 20.

## Usage

```bash
npm create pledge-app@latest my-app -- --template blog --no-install
```

The CLI asks for anything you leave out: the project name, the template and whether to install dependencies.

| Flag | Description |
| --- | --- |
| `--template <name>`, `-t` | Starter template (see below). |
| `--framework <name>`, `-f` | Accepted for compatibility. Only `react` is valid. |
| `--install`, `--no-install` | Install dependencies, or skip the prompt and do not install. |

## API

Templates:

| Template | Contents |
| --- | --- |
| `default` | Starter app with a single page. |
| `blog` | Blog with static generation and dynamic routes. |
| `api` | REST API with CRUD routes. |
| `saas` | Marketing page with pricing, features and testimonials. |
| `portfolio` | Personal portfolio with a projects showcase and contact page. |
| `dashboard` | Admin app: tenant-scoped orders table, validated forms, role-gated refunds, audit log. |
| `ecommerce` | Store: server-priced cart, checkout with a pluggable payment provider, signed payment webhook, staff inventory table. |
| `portal` | Client portal: per-client tenancy, invites, upload checks, signed expiring downloads. |

`dashboard`, `ecommerce` and `portal` also depend on `@pledgestack/kit` and `@pledgestack/secret`.

Each scaffold writes:

- `app/`: the template's file-based routes.
- `pledge.config.ts`: the framework config.
- `package.json`: `pledgestack` and `pledgepack` versions resolved from the npm registry at scaffold time. The dist-tag follows the scaffolder's own release channel (an `rc` build asks for `rc` and falls back to `latest`). Offline, it uses `latest`.
- `tsconfig.json`: React JSX settings.
- `.gitignore` and `pnpm-workspace.yaml`. The workspace file approves the `pledgepack` and `esbuild` build scripts (`allowBuilds` for pnpm 11, `onlyBuiltDependencies` for pnpm 10), so the native binary installs without a manual `approve-builds` step.

## Notes

PledgeStack is React only. The Vue, Solid and Svelte starters and the `pledge` template (React with a Rust backend through `.psx` files) were removed in 0.3. `--framework vue|solid|svelte` and `--template pledge` exit with a migration message. Apps on those stacks can stay on `create-pledge-app` 0.1 and `pledgestack` 0.2.x.

`pledge create` was removed from the main CLI. Use `npm create pledge-app@latest`.

## License

MIT
