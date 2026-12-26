# pledgestack-deploy

The code behind `pledge deploy`: it builds the app, writes a `wrangler.toml` when Cloudflare has none, and drives the provider CLI (`--dry-run` builds without uploading). It publishes the static site in `.pledge/static`, not the server: `pledge deploy` stops when the app has API routes, middleware or pages rendered per request, unless you add `--force`.

> **Optional targets.** Cloudflare, Vercel and Netlify are optional. PledgeJS's first-class targets are self-hosting on Node (`pledge build && pledge start`) and Docker (`pledge docker`); `pledge deploy` says so every time it runs.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

```bash
pledge deploy --target vercel --dry-run
pledge deploy --target cloudflare --project my-app --branch main
pledge deploy init --target docker   # files for self-hosting: node, docker, procfile, render, fly or helm
```

## API

- `deploy(config, options?)` — builds the app, then runs the provider CLI unless `dryRun`. Options: `target` (`'cloudflare' | 'vercel' | 'netlify' | 'auto'`), `dryRun`, `project`, `branch`, `verbose`, `afterBuild` (runs after the build and before the upload; throwing stops the deploy). Resolves to `{ success, target, url?, message, durationMs }`.
- `detectTarget(config)` — reads `pledgepack.edge.target` from the config, then looks for `wrangler.toml` or `wrangler.jsonc`, `vercel.json` and `netlify.toml`. The default is `cloudflare`.
- `cloudflareAdapter`, `vercelAdapter`, `netlifyAdapter`, `deployAdapters` — per-provider adapters (`detect`, `deploy`, `generateConfig`, which returns the text of the config file).
- `deployEnv(prefixes, extra?)` — the filtered environment passed to provider CLIs: base `PATH`/`HOME` plumbing plus variables with the named prefixes, never the full `process.env`.

## Notes

The build step re-invokes the currently-running CLI (`process.execPath` + `process.argv[1]`), so deploy works when `pledge` isn't on `PATH` (e.g. `node dist/bin.js deploy`).

Real deploys run the provider CLI through `npx` (`wrangler`, `vercel`, `netlify`), and you must be signed in to it. The files built here are uploaded as they are: Vercel gets them through `.vercel/output` (`vercel deploy --prebuilt`), which is written anew each time, and Netlify with `--no-build`. A folder already linked to a project keeps it.

## License

MIT
