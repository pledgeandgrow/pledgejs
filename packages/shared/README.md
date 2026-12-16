# pledgestack-shared

Shared types, config helpers and small runtime utilities used by every PledgeStack package: `PledgeConfig` + `defineConfig`, route/render types, the `RendererAdapter` / `BundlerAdapter` interfaces and registry, HTML escaping, crypto helpers and render-security (CSP nonce / SRI).

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add pledgestack-shared
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
import { defineConfig, escapeHtml, getRendererRegistry } from 'pledgestack-shared';

export default defineConfig({ security: 'strict' });
console.log(escapeHtml('<b>'));
console.log(getRendererRegistry().list());
```

## API

- `defineConfig`, `resolveConfig`, `validateConfig`, `PledgeConfig`, `definePlugin`, `PluginRunner`.
- `RendererAdapter`, `RendererRegistry`, `getRendererRegistry()`, `getLayoutChain()`.
- `BundlerAdapter`, `BoundedLRUMap`, transform helpers.
- `escapeHtml`, `escapeJsonForScript`, `applyScriptSecurity`, crypto helpers.
- Typed sinks: `html`/`unsafeHtml` (`SafeHtml`), `safeUrl`/`unsafeUrl`, `sql`/`unsafeSql`, `safePath`/`unsafePath`, `route()` typed hrefs.
- Untrusted input: `untrusted`, `validate`, `safeValidate`, `requestInput`, `InputValidationError`.
- Sprouts: `SPROUT_TAG`, `GROW_STRATEGIES`, `DEFAULT_MAX_PROPS_BYTES`, `makeSproutInfo`, `serializeSproutProps`, `validateSproutName`, `SproutPropsError` (shared by `pledgestack-html` and `pledgestack-client`).
- Personal data: `pii`, `revealPii`, `redactPii`, `isPii` and the other markers re-exported by `pledgestack-privacy`; `ipForLog`, `truncateIp`, `scrubError`.
- CSRF form constants: `FORM_CSRF_FIELD` (`_csrf`), `FORM_CSRF_HOST_COOKIE` (`__Host-pledge_csrf`), `FORM_CSRF_COOKIE` (`__pledge_csrf`), `csrfCookieName(url)`, `readCsrfCookie`.
- Audit log chain: `auditEntryHash`, `verifyAuditChain`, `parseAuditLogLines`.
- `compileMDX` (MDX to JS, also re-exported from `pledgestack-server`).

## Notes

Subpath imports (`pledgestack-shared/<module>`) are available for individual modules.

## License

MIT
