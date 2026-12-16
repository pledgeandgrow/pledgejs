# pledgestack-deploy

One-call deployment helpers for PledgeStack builds: generates target config (`wrangler.toml`, `vercel.json`, `netlify.toml`) and drives the provider CLI (`--dry-run` supported).

> **Optional targets.** Cloudflare, Vercel and Netlify are optional. PledgeStack's first-class targets are self-hosting on Node (`pledge build && pledge start`) and Docker (`pledge docker`); `pledge deploy` says so every time it runs.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

```ts
import { deploy, detectTarget } from 'pledgestack-deploy';

const target = detectTarget(config); // 'cloudflare' | 'vercel' | 'netlify'
const result = await deploy(config, { target, dryRun: true });
console.log(result);
```

## API

- `deploy(config, options?)` — builds provider config, then runs the provider CLI unless `dryRun`. Options: `target` (`'cloudflare' | 'vercel' | 'netlify' | 'auto'`), `dryRun`, `project`, `branch`, `verbose`. Resolves to `{ success, target, url?, message, durationMs }`.
- `detectTarget(config)` — picks a target from config and project files.
- `cloudflareAdapter`, `vercelAdapter`, `netlifyAdapter`, `deployAdapters` — per-provider adapters (`detect`, `deploy`, `generateConfig`).
- `deployEnv(prefixes, extra?)` — the filtered environment passed to provider CLIs: base `PATH`/`HOME` plumbing plus variables with the named prefixes, never the full `process.env`.

## Notes

The build step re-invokes the currently-running CLI (`process.execPath` + `process.argv[1]`), so deploy works when `pledge` isn't on `PATH` (e.g. `node dist/bin.js deploy`).

Real deploys require the provider CLI (`wrangler`, `vercel`, `netlify`) to be installed and authenticated; tests that need them are skipped when absent.

## License

MIT
