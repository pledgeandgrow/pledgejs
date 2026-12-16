# pledgestack-bundler-pledgepack

PledgePack bundler adapter for PledgeStack: it runs the native `pledgepack` binary for production builds and the dev server.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

PledgePack is the default and the only production bundler. `pledge build` refuses `bundler: 'vite'`.

## Install

```bash
pnpm add pledgestack-bundler-pledgepack
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations. It depends on the `pledgepack` package, whose postinstall script downloads the native binary. Allow that build script in pnpm (`allowBuilds`).

## Usage

```ts
import { pledgepackAdapter, resolveBinary } from 'pledgestack-bundler-pledgepack';

if (!resolveBinary()) throw new Error('pledgepack binary missing: run "pnpm rebuild pledgepack"');
const result = await pledgepackAdapter.build(config);
if (!result.success) console.error(result.error);
```

## API

- `pledgepackAdapter` (also the default export): the `BundlerAdapter` from `pledgestack-shared`, with `build`, `startDevServer`, `transformFile` and `resolveProductionPath`. `transformFile` delegates `.ts`, `.tsx` and `.mdx` to `pledgestack-server`.
- `resolveBinary()`, `runPledgepack(args)`, `pledgepackBinaryVersion()`, `MIN_PLEDGEPACK_VERSION`: find, check and run the native binary.
- Manifest helpers: `validateManifestFile`, `validateRouteManifest`, `routeAssetsFromManifest`, `writeRouteAssets`, `manifestCapabilities`, `manifestCspSources`.
- Contract v3 build inputs: `createBuildPolicyV2` / `writeBuildPolicyV2` (capabilities, secret markers, budgets), `planClientEntries` / `writeClientEntries` (the shared runtime, per-route hydration entries, and one entry per `*.island.tsx` or `*.sprout.tsx`), `collectServerEntryFiles`.
- Diagnostics: `readDiagnostics`, `parseDiagnostics`, `formatDiagnostics`, `DIAGNOSTIC_CODES` (e.g. `PP-CAP-001`, `PP-SEC-001`), `PledgepackDiagnosticsError`.
- Reports: `jsBudgetReport`, `formatJsBudgetReport`, `securityPanelData`.

## Notes

The binary from npm must be `pledgepack` >= `MIN_PLEDGEPACK_VERSION` (0.5.0, the first release that speaks contract v3). Older versions are refused. The declared dependency range is still `^0.4.2`, so until `pledgepack` 0.5.0 is on npm, point `PLEDGEPACK_BINARY` at a 0.5.0+ binary.

Set `PLEDGEPACK_BINARY=/path/to/pledge` to use a local or newer binary. A path that does not exist fails at once. Set `PLEDGEPACK_BINARY_SHA256` as well to have the adapter check the binary's digest before it runs it.

`security: 'strict'` in `pledge.config` is passed to every PledgePack process as `PLEDGE_SECURITY_PRESET=strict`.

## License

MIT
