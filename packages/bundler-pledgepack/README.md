# pledgestack-bundler-pledgepack

PledgePack bundler adapter for PledgeJS: it runs the native `pledgepack` binary for production builds and the dev server.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

PledgePack is the default and the only production bundler. `pledge build` refuses `bundler: 'vite'`.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

Nothing to import: the `pledge` CLI uses this adapter by default.

```bash
pledge dev
pledge build
```

## API

- `pledgepackAdapter` (also the default export): the `BundlerAdapter` from `pledgestack-shared`, with `build`, `startDevServer`, `transformFile`, `resolveProductionPath` and `securityPanel` (data for the dev toolbar). `transformFile` delegates `.ts`, `.tsx` and `.mdx` to `pledgestack-server`.
- `resolveBinary()`, `runPledgepack(args)`, `pledgepackBinaryVersion()`, `MIN_PLEDGEPACK_VERSION`: find, check and run the native binary.
- Manifest helpers: `validateManifestFile`, `validateRouteManifest`, `routeAssetsFromManifest`, `writeRouteAssets`, `manifestCapabilities`, `manifestCspSources`.
- Contract v3 build inputs: `createBuildPolicyV2` / `writeBuildPolicyV2` (capabilities, secret markers, budgets), `planClientEntries` / `writeClientEntries` (the shared runtime, per-route hydration entries, and one entry per `*.island.*` or `*.sprout.*` file), `collectServerEntryFiles`.
- Diagnostics: `readDiagnostics`, `parseDiagnostics`, `formatDiagnostics`, `DIAGNOSTIC_CODES` (e.g. `PP-CAP-001`, `PP-SEC-001`), `PledgepackDiagnosticsError`.
- Reports: `jsBudgetReport`, `jsBudgetReportFromManifest`, `formatJsBudgetReport`, `securityPanelData`.

## Notes

The binary from npm must be `pledgepack` >= `MIN_PLEDGEPACK_VERSION` (0.5.0, the first release that speaks contract v3). Older versions are refused. The declared dependency range is `^0.6.1`; `PLEDGEPACK_BINARY` points at another binary (a local build) instead.

Set `PLEDGEPACK_BINARY=/path/to/pledge` to use a local or newer binary. A path that does not exist fails at once. Set `PLEDGEPACK_BINARY_SHA256` as well to have the adapter check the binary's digest before it runs it.

`security: 'strict'` in `pledge.config` is passed to every PledgePack process as `PLEDGE_SECURITY_PRESET=strict`.

## License

MIT
