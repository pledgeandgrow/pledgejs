# pledgestack-renderer-react

React renderer adapter for PledgeStack: SSR (`renderToString`), streaming (`renderToPipeableStream`), React Server Components, PPR, error boundaries, layout/template/loading chains and the client hydration script.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. It ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack), which is what apps install.

## Install

Not installed on its own: it ships inside [`pledgestack`](https://www.npmjs.com/package/pledgestack).

## Usage

```ts
import { ReactRendererAdapter } from 'pledgestack-renderer-react';
import { getRendererRegistry } from 'pledgestack-shared';

// Importing the package registers a ReactRendererAdapter automatically;
// the registry can be queried by framework name:
const adapter = getRendererRegistry().get('react') ?? new ReactRendererAdapter();
const html = await adapter.renderToString(ctx);
```

## API

- `ReactRendererAdapter` implements `RendererAdapter`: `renderToString`, `renderToStream`, `renderToReadableStream`, `renderNotFound`, `renderRSC`, `renderRSCStream`, `prerenderStaticShell`, `renderDynamicHoles`, `generateClientScript`, `generateRSCClientScript`. It handles `.tsx`, `.ts`, `.jsx` and `.js` route files.

This is the only export. Use `Link` from `pledgestack-client` (or `pledgestack/client`).

## Notes

This adapter renders pages for `render: 'react'` (the default). Apps with `render: 'html'` use `pledgestack-html` instead and run React only in sprouts.

`react-server-dom-webpack` is an optional peer dependency, needed for RSC. The `pledgestack` CLI already bundles this adapter.

## License

MIT
