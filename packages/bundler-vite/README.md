# pledgestack-bundler-vite

Vite bundler adapter for PledgeJS, kept as a dev-only fallback for machines that cannot run the native PledgePack binary.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

Vite support ends on 2027-06-30. After that date the adapter may be removed. PledgePack is the only production bundler.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  bundler: 'vite',
});
```

Install `vite` (5 or later) in the app as well; `pledgestack` does not include it. The CLI loads the adapter by name.

## API

- `viteAdapter` (also the default export): the `BundlerAdapter` from `pledgestack-shared`, with `name`, `build(config)`, `startDevServer(config, options)`, `transformFile(path, options)` and `resolveProductionPath(path, config)`. The dev server handle has `reload(modulePath)` and `reloadAll()`.

## Notes

- `pledge dev` prints a one-time warning when `bundler: 'vite'` is set.
- `pledge build` refuses `bundler: 'vite'`. `PLEDGE_ALLOW_VITE_BUILD=1` forces an unsupported Vite build, except under `security: 'strict'`. Only the PledgePack path writes the route manifest, server modules and asset pipeline.
- `pledge codemod retire-vite` removes the setting, the adapter imports and the package.json entry from a project.

## License

MIT
