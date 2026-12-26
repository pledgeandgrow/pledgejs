# pledgestack-renderer-react

React renderer adapter for PledgeJS: SSR (`renderToString`), streaming (`renderToPipeableStream`), React Server Components, PPR, error boundaries, layout/template/loading chains and the client hydration script.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

Apps do not call it: `pledge dev`, `pledge build` and `pledge start` use it. Importing `pledgestack/server` registers it, and code that needs the adapter reads it from the registry:

```ts
import 'pledgestack/server'; // registers the React adapter
import { getRendererRegistry } from 'pledgestack';

const adapter = getRendererRegistry().get('react');
```

## API

- `ReactRendererAdapter` implements `RendererAdapter`: `renderToString`, `renderToStream`, `renderToReadableStream`, `renderNotFound`, `renderRSC`, `renderRSCStream`, `prerenderStaticShell`, `renderDynamicHoles`, `generateClientScript`, `generateRSCClientScript`. It handles `.tsx`, `.ts`, `.jsx` and `.js` route files.

This is the only export. Use `Link` from `pledgestack/client`.

## Notes

This adapter renders pages for `render: 'react'` (the default). Apps with `render: 'html'` use `pledgestack-html` instead and run React only in sprouts.

`react-server-dom-webpack` is an optional peer dependency, needed for real RSC payloads: install it in the app. Without it the adapter falls back to normal server rendering. The `pledgestack` package already bundles this adapter.

## License

MIT
