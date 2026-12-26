# pledgestack-html

PledgeJS's own server renderer. Pages and layouts are ordinary `.tsx`
files, rendered to HTML on the server **without React**. Interactive parts
are **sprouts**: components that render on the server and grow into live
React components in the browser. React runs only there, and a
sprout made with `vanillaSprout()` from `pledgestack/sprout` needs no React at all.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/html`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/html`. Requires Node.js >= 20.

## Usage

Turn it on in `pledge.config.ts`:

```ts
import { defineConfig } from 'pledgestack/config';

export default defineConfig({ render: 'html' });
```

and point JSX at `pledgestack/html` in `tsconfig.json`:

```json
{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "pledgestack/html" } }
```

```tsx
// app/orders/page.tsx: runs on the server, ships no JavaScript
import OrdersTable from './OrdersTable.sprout';

export default async function OrdersPage() {
  const rows = await orders.list();
  return (
    <main class="page">
      <h1>Orders</h1>
      <OrdersTable rows={rows} grow="visible" />
    </main>
  );
}
```

```tsx
// app/orders/OrdersTable.sprout.tsx: the only code that ships to the browser
/** @jsxImportSource react */
import { useState } from 'react';
import { sprout } from 'pledgestack/client';

export default sprout('OrdersTable', function OrdersTable({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState<'date' | 'total'>('date');
  // …
});
```

## What pages can do

- Function components, including `async` ones (awaited in place).
- `class` or `className`, `for` or `htmlFor`, `style` objects, boolean attributes.
- `metadata` / `generateMetadata`, `viewport`, `layout`, `template`, `head`,
  `error` and `not-found` files, as with the React renderer.

The page is rendered fully, then sent: this renderer does not stream.

Pages cannot use hooks, context, refs or event handlers (`onClick`): those
need the browser. Put them in a sprout.

## Security rules

Every rule throws or neutralises at render time:

1. Text and attribute values are escaped.
2. Element and attribute names are validated, so spreading untrusted keys
   cannot inject markup.
3. `on*` attributes are refused (inline handlers are also what a CSP blocks).
4. `javascript:`, `vbscript:` and non-image `data:` URLs in URL attributes
   (`href`, `src`, `action`, `srcset`, …) become `about:blank#blocked`.
5. `<script>`/`<style>` text that could end the element early is refused.
6. Unescaped markup needs a `SafeHtml` value: the `html` tagged template or
   `unsafeHtml(markup, justification)`, both listed by `pledge audit`.
   `dangerouslySetInnerHTML.__html` accepts only `SafeHtml`.
7. Sprout props must be plain JSON data: functions, class instances, cycles,
   `Secret` and `SafeHtml` values are refused (a `Date` is sent as an ISO string), and props over 64 KiB (configurable) are too.

## API

- `pledgestack/html`: `renderToHtml(node, { onSprout? })`, `Fragment`, `html` (tagged template returning `SafeHtml`), `unsafeHtml(markup, justification)`, `isSafeHtml`, `isHtmlNode`, `sanitizeUrl`, `BLOCKED_URL`, `registerSproutRuntime`, `GROW_STRATEGIES`, `HtmlRenderError`, `SproutPropsError`.
- `pledgestack/html/jsx-runtime`, `pledgestack/html/jsx-dev-runtime`: the JSX runtimes (`jsx`, `jsxs`, `jsxDEV`, `Fragment`).
- Inside this workspace only, `pledgestack-html/adapter`: `createHtmlRenderer()` (the `RendererAdapter` that `pledgestack-core` loads for `render: 'html'`), `HtmlRendererAdapter`, `htmlDocument`.

A sprout's `grow` prop is one of `'load'`, `'visible'` (the default), `'idle'`, `'interaction'` or `'media'` (with `growMedia`). `sprout()` options: `ssr` (default `true`), `maxPropsBytes` (default 64 KiB).

Design: [docs/design/html-renderer-and-sprouts.md](../../docs/design/html-renderer-and-sprouts.md).

## License

MIT
