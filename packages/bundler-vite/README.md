# pledgestack-bundler-vite

Vite bundler adapter for PledgeStack, kept as a dev-only fallback for machines that cannot run the native PledgePack binary.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

Vite support ends on 2027-06-30. After that date the adapter may be removed. PledgePack is the only production bundler.

## Install

```bash
pnpm add -D pledgestack-bundler-vite vite
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations. `vite` is a peer dependency. The `pledgestack` CLI bundles this adapter but not Vite: an app that sets `bundler: 'vite'` must install `vite` itself, which the adapter loads lazily.

## Usage

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';

export default defineConfig({
  bundler: 'vite',
});
```

The CLI loads the adapter by name. You can also call it directly:

```ts
import { viteAdapter } from 'pledgestack-bundler-vite';

const result = await viteAdapter.build(config);
if (!result.success) console.error(result.error);
```

## API

- `viteAdapter` (also the default export): the `BundlerAdapter` from `pledgestack-shared`, with `name`, `build(config)`, `startDevServer(config, options)`, `transformFile(path, options)` and `resolveProductionPath(path, config)`. The dev server handle has `reload(modulePath)` and `reloadAll()`.

## Notes

- `pledge dev` prints a one-time warning when `bundler: 'vite'` is set.
- `pledge build` refuses `bundler: 'vite'`. `PLEDGE_ALLOW_VITE_BUILD=1` forces an unsupported Vite build, except under `security: 'strict'`. Only the PledgePack path writes the route manifest, server modules and asset pipeline.
- `pledge codemod retire-vite` removes the setting, the adapter imports and the package.json entry from a project.

## License

MIT
