# create-pledge-app

Scaffolding CLI for new PledgeStack applications.

## Usage

```bash
npx create-pledge-app my-app
# or
pnpm create pledge-app my-app
```

(`pledge create` was removed from the main CLI in 0.3 — use `npm create pledge-app@latest`.)

### Flags

| Flag | Description |
|---|---|
| `--template <name>` / `-t` | Template to scaffold (see below) |
| `--framework <name>` / `-f` | Accepted for compatibility; only `react` is valid |
| `--install` / `--no-install` | Skip the "install dependencies?" prompt |

```bash
npx create-pledge-app my-app --template blog --framework react --no-install
```

## React only

PledgeStack renders with React. The Vue, Solid and Svelte starters and the
`pledge` template (React + Rust backend via `.psx`) were removed in 0.3;
`--framework vue|solid|svelte` and `--template pledge` exit with a migration
message. Apps on those stacks can stay on create-pledge-app 0.1 /
pledgestack 0.2.x.

## Templates

- **default** — Full-featured starter with blog, features page, and dark theme
- **blog** — Blog with static generation and dynamic routes
- **api** — REST API with CRUD routes
- **saas** — SaaS landing page with pricing, features, and testimonials
- **portfolio** — Personal portfolio with projects showcase and contact
- **dashboard** — Admin dashboard with sidebar, stats, charts, and data table
- **ecommerce** — Product listing with filters, cart, and checkout UI

## What gets generated

Each scaffold writes:

- `app/` — file-based routes from the chosen template
- `pledge.config.ts` — framework config
- `package.json` — with `pledgestack` + `pledgepack` versions resolved from the
  npm registry. The dist-tag matches the scaffolder's own release channel
  (an rc build resolves `rc`, falling back to `latest` when that tag isn't
  published yet; `latest` is used when offline)
- `tsconfig.json` — React JSX settings
- `.gitignore`, `pnpm-workspace.yaml` — the workspace file pre-approves
  `pledgepack`/`esbuild` build scripts (`allowBuilds` for pnpm 11,
  `onlyBuiltDependencies` for pnpm 10) so the native binary postinstall works
  without a manual `approve-builds` step

## Development

```bash
pnpm build   # Compile TypeScript
pnpm dev     # Watch mode
```
