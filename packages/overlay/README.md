# pledgestack-overlay

Development-time UI for PledgeStack: error overlay with structured stack frames, devtools panel (routes, cache, timings), cache inspector and a React component inspector/element picker.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/overlay`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/overlay`. Requires Node.js >= 20.

## Usage

```tsx
import { ErrorOverlay, DevTools } from 'pledgestack/overlay';

export function DevShell({ error }: { error?: Error }) {
  return (
    <>
      {error && (
        <ErrorOverlay
          errors={[{ id: '1', message: error.message, stack: error.stack, timestamp: Date.now(), type: 'runtime', severity: 'error' }]}
        />
      )}
      <DevTools routes={[]} cacheEntries={[]} />
    </>
  );
}
```

## API

- `ErrorOverlay`, `DevTools`, `CacheInspector`, `ComponentInspector`, `ElementPicker`.
- `createDevtoolsMiddleware({ scriptUrl? })` — collects routes/cache entries for the devtools UI; when `scriptUrl` is given it injects that script before `</body>` (development only). Nothing is injected by default.

## Notes

Intended for development builds; do not ship it to production.

## License

MIT
