# Design: our own HTML renderer, Sprouts and `pledgestack/ui`

Status: accepted 2026-12-14. Phase 1 is on `main`: `render: 'html'` is an
opt-in (the `blog` starter uses it). Of phase 2, more `pledgestack/ui`
components are done; the rest of phase 2 and phase 3 are not.

## Why

PledgeJS is the full-stack React framework for apps that handle other
people's data. Two things follow from that:

- **Less code on the server that we don't control.** The worst React
  vulnerabilities so far (CVE-2025-55182 "React2Shell" and its follow-ups)
  were in the Server Components protocol that runs on the server. A page that
  is plain HTML has no such protocol to attack.
- **Our own identity.** Being "Next.js, again" gives nobody a reason to switch.
  Owning the page layer, the interactive layer's guarantees, the component kit,
  the security layer and the bundler does.

We keep React where it is strongest: interactive components in the browser,
with its whole ecosystem.

## The three layers

| Layer | Who renders it | Where | JavaScript in the browser |
| --- | --- | --- | --- |
| Pages, layouts, error/not-found files | `pledgestack/html` (ours) | server | none |
| **Sprouts** (interactive parts) | React by default (pluggable) | browser, optionally server-rendered first | only the sprouts on the page |
| `pledgestack/ui` components | `pledgestack/html` (most), sprouts (the interactive ones) | both | only for interactive ones |

An app opts in with `render: 'html'` in `pledge.config.ts`. `render: 'react'`
(today's behaviour, including RSC) stays the default until 1.0, then the
default flips.

## Layer 1: `pledgestack/html`, the page renderer

Pages stay `.tsx`. JSX is only syntax: TypeScript and every bundler compile
it to calls into whatever `jsxImportSource` names. The starter tsconfig sets:

```json
{ "jsx": "react-jsx", "jsxImportSource": "pledgestack/html" }
```

so editors, type checking and autocompletion work with no new tooling (a
custom file format such as `.astro` needs its own language server).

```tsx
// app/orders/page.tsx — renders on the server, ships no JavaScript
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

What it supports:

- Function components, **including `async` ones** (awaited in place; React's
  `renderToString` cannot do this without Server Components).
- Fragments, arrays, `null`/`undefined`/booleans (render nothing), numbers.
- `class` and `className`, `for` and `htmlFor`, `style` objects, boolean
  attributes, `SafeHtml` values (the `html` template, `unsafeHtml(markup,
  justification)`) and `dangerouslySetInnerHTML` with a `SafeHtml` value.
- The same file conventions as today: `layout`, `page`, `error`, `not-found`,
  `head`, `template`, `metadata`/`generateMetadata`, `viewport`.
- Phase 2: `definePage()` with the same contract as `pledgestack/client`'s
  (typed params, validated search params, loader data), marked with the same
  `Symbol.for('pledgestack.page')` so `pledge typegen` treats them alike.
  Until then pages are plain (optionally async) functions of `params` and
  `searchParams`.

What it deliberately does not support: hooks, context, state, effects, event
handler props. Those need the browser; they belong in a sprout. A page that
passes `onClick={fn}` fails to render with a message that says so.

### Security rules (each one has a test)

1. **Text is escaped**: `& < > " '` in text and attribute values.
2. **Tag and attribute names are validated** (tags `[A-Za-z][A-Za-z0-9-]*`,
   attributes `[A-Za-z_:][A-Za-z0-9_:.-]*`); anything else throws, so spreading a user-controlled object cannot inject
   attributes or break out of a tag.
3. **No inline handlers**: `on*` attributes throw, whether the value is a
   function or a string. Inline JavaScript is also what a CSP forbids.
4. **Dangerous URLs are neutralised**: a `javascript:`, `vbscript:` or
   non-image `data:` URL in `href`, `src`, `action`, `formaction`, `poster`,
   `xlink:href`, `cite`, `background`, `data`, `manifest`, `ping` or
   `codebase` becomes `about:blank#blocked`
   (React 19 does the same). Control characters and whitespace tricks
   (`java\tscript:`) are stripped before the check.
5. **`<script>` and `<style>` content** is accepted only as a string with no
   closing tag inside (`</script`, `</style`, any case, also `<!--`); anything
   else throws. Use `dangerouslySetInnerHTML` only for content you generated.
6. **Raw HTML is explicit**: unescaped markup must be `SafeHtml` (the `html`
   template or `unsafeHtml(markup, justification)`, both listed by `pledge
   audit`); `dangerouslySetInnerHTML.__html` accepts nothing else.
7. **Void elements** (`img`, `br`, `input`, …) with children throw.

## Layer 2: Sprouts

A sprout is a component that becomes interactive in the browser. The name
comes from Pledge **and Grow**: the server plants it as HTML and it grows in
the browser.

```tsx
// app/orders/OrdersTable.sprout.tsx — the file name is the sprout name
/** @jsxImportSource react */
import { useState } from 'react';
import { sprout } from 'pledgestack/client';

export default sprout('OrdersTable', function OrdersTable({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState('date');
  return <table>…</table>;
});
```

Used from a page like any component, plus a `grow` prop:

| `grow` | When it becomes interactive |
| --- | --- |
| `"load"` | as soon as the page loads |
| `"visible"` (default) | when scrolled into view |
| `"idle"` | when the browser is idle |
| `"interaction"` | on the first click, focus or key press inside it |
| `"media"` | when `growMedia` (a media query) matches |

Rendering: the page renderer writes

```html
<pledge-sprout data-sprout="OrdersTable" data-grow="visible" data-props='{"rows":[…]}'>…server HTML…</pledge-sprout>
```

The server HTML inside is produced by the sprout's runtime (React's
`react-dom/server` `renderToString` for React sprouts). That is the only React
code on the server, it only renders props the server itself chose, and it
never parses a request: no Flight, no server actions. `ssr: false` in the
sprout options skips it (the browser renders it from scratch). The options
are `sprout(name, Component, { ssr, maxPropsBytes, runtime })`; the name must
match `[A-Za-z][A-Za-z0-9_-]{0,63}`.

The bundler emits one browser entry per sprout, as it does for islands today
(`bundler-pledgepack/src/entries.ts`), and `mountSprout()` hydrates every
`<pledge-sprout>` with that name when its `grow` condition is met.

### What makes a sprout more than an island

1. **Checked props.** Props cross to the browser as JSON. The renderer accepts
   strings, finite numbers, booleans, `null`, arrays and plain objects, and
   `Date` (sent as an ISO string). It throws, naming the prop path, on
   functions, class instances, `Map`/`Set`, `bigint`, symbols, cycles, and
   any `pledgestack/secret` value. A secret can never reach the browser
   through a sprout by accident.
2. **Size limits.** Props over 64 KiB per sprout throw (configurable), so a
   page can't silently inline a whole table into HTML; a per-sprout
   JavaScript budget joins the bundler's existing JS budget (phase 2).
3. **Only props.** A sprout gets nothing from the server except its props: no
   request, no session, no loader data it wasn't given.
4. **Runtime-neutral.** `sprout()` records which runtime renders it
   (`react`, or `vanilla` for `vanillaSprout()`). Other runtimes register
   with `registerSproutRuntime(name, runtime)` from `pledgestack/html` and
   `registerSproutAdapter(name, adapter)` in the browser, without changing
   pages (see "Sprout adapters" below).

`*.island.tsx` / `island()` keep working and are treated as sprouts in
`render: 'html'` apps; the docs and starters use sprouts. In a
`render: 'react'` app a sprout is an ordinary React component that writes the
same `<pledge-sprout>` wrapper, so the same file works in both modes.

`render: 'html'` pages have no whole-page hydration: `hydration: 'full'` is a
config error (and a build error per page); use `'islands'` (sprouts only) or
`'none'`.

### Sprout adapters (sprouts without React)

Growing a sprout in the browser is split in two:

- **`pledgestack/sprout`** has no React. It finds `<pledge-sprout>`
  elements, reads their props, waits for the `grow` condition and hands each
  instance to the **adapter** of the sprout's runtime. Generated sprout
  entries import `mountSprout` from here.
- **Adapters** do the growing. `sprout()` from `pledgestack/client`
  registers the `react` adapter (hydrate, or render with `ssr: false`);
  `vanillaSprout()` from `pledgestack/sprout` registers `vanilla`. Other
  runtimes call `registerSproutAdapter(name, { grow })` in the browser and
  `registerSproutRuntime(name, …)` from `pledgestack/html` on the server.

So a page whose sprouts are all vanilla downloads no framework. The shared
runtime entry (loaded on every page with JavaScript) imports React's pledge
hydration only when the app has a whole-page (`hydration: 'full'`) entry or
an `*.island.*` file; in an app whose client code is only sprouts it is
empty, and React reaches the browser only with a React sprout. The `admin`
starter's chart is a React sprout for that reason: its sign-in page
(`pledge add auth`) then loads only the guard sprout, about 7.5 kB brotli
instead of 78 kB.

Generated sprout and island entries import the file with its extension:
pledgepack's dev server resolves an extensionless import as `.tsx`, so a
`*.sprout.ts` file failed to load in `pledge dev`.

```ts
// app/Counter.sprout.ts
import { html, vanillaSprout } from 'pledgestack/sprout';

export default vanillaSprout('Counter', {
  // Server HTML, rendered by pledgestack/html with all of its rules.
  render: ({ start }: { start: number }) => html`<button type="button">Clicked ${start} times</button>`,
  // Browser: attach to that HTML when the grow condition is met.
  grow(el, { start }) {
    const button = el.querySelector('button')!;
    let n = start;
    button.addEventListener('click', () => { button.textContent = `Clicked ${++n} times`; });
  },
});
```

- `render` returns an `html` template result, a string (escaped as text) or
  `pledgestack/html` JSX; it runs through the page renderer, so text is
  escaped and dangerous URLs are blocked exactly as in pages. Import `html`
  from `pledgestack/sprout`: the sprout file is also bundled for the browser,
  and `pledgestack/html` (the server renderer) would bring React's server
  renderer with it.
- When React renders the page (a `render: 'react'` app), the vanilla sprout writes the same
  wrapper through the `createElement` the React side registers
  (`setSproutCreateElement` in `pledgestack-shared`); `render` must then
  return an `html` template result or a string. Without
  `render`, `ssr` is off and `grow` builds the DOM itself (`hydrated: false`).
- Props get the same checks and size limit as React sprouts.
- A **web component** is a vanilla sprout whose `grow` defines the element
  (`customElements.define`) and puts it in `el`.
- Errors thrown by `grow` are reported per instance; the other instances
  still grow.
- The adapter registry lives on `globalThis` under a registered symbol,
  because the published `pledgestack` package bundles `pledgestack/client`
  and `pledgestack/sprout` separately.

## Layer 3: `pledgestack/ui`

Accessible, styled components for business apps, written for
`pledgestack/html`, plus one stylesheet (`pledgestack/ui.css`, CSS custom
properties for theming, light and dark).

- Phase 1, zero JavaScript (shipped): `Button`/`LinkButton`, `Card`,
  `Badge`, `Alert`, `Stack`, `PageHeader`, `Input`, `Select`, `Textarea`,
  `Checkbox` (each with label, hint and error wired with `aria-*`), `Table`
  (with caption and empty state), `Pagination` (links, `paginationWindow`),
  `Nav`, `SkipLink`, `VisuallyHidden`, `Disclosure` (`<details>`), and `cx`.
- Added since, also zero JavaScript (`packages/ui/src/more.tsx`): `Dialog`
  (with `DialogOpen` and `DialogClose`), `Menu`, `Tabs`, `Breadcrumbs`,
  `RadioGroup`, `CheckboxGroup`, `ErrorSummary`, `EmptyState`, `Facts`,
  `Stat` and `Progress`.
- Not built, sprouts: `Toast`, `Combobox`, `DataTable` (sorting and filtering
  in the browser).

Native elements first (`<dialog>`, `<details>`, `<form>`): many "interactive"
widgets need no JavaScript at all.

## Changes by package

The `pledgestack-*` names and `@pledgestack/ui` are packages inside this repository. Apps install
`pledgestack` and import `pledgestack/html`, `pledgestack/sprout`,
`pledgestack/client` and `pledgestack/ui`.

| Package | Change |
| --- | --- |
| new `pledgestack-html` | JSX runtime (`jsx-runtime`, `jsx-dev-runtime`), `renderToHtml`, `html` / `unsafeHtml`, `sanitizeUrl`, `registerSproutRuntime`, the `RendererAdapter` for `render: 'html'` (`pledgestack-html/adapter`, `createHtmlRenderer`) |
| `pledgestack-client` | `sprout()`, `mountSprout()` with `grow` strategies; `pledgestack-client/sprouts` (no React): `mountSprout`, `vanillaSprout`, `registerSproutAdapter` |
| `pledgestack-shared` | `render?: 'react' \| 'html'` in the config |
| `pledgestack-core` | `initRenderer` loads the HTML adapter when `render: 'html'` |
| `pledgestack-bundler-pledgepack` | `*.sprout.tsx` entries (as islands); `render: 'html'` pages default to sprout-only hydration |
| `pledgestack` (cli) | `pledgestack/html` export (+ `jsx-runtime`, `jsx-dev-runtime`), `pledgestack/sprout` |
| new `@pledgestack/ui` | components and `ui.css` |
| `create-pledge-app` | starters move to `render: 'html'` one at a time (the scaffolded tsconfig sets `jsxImportSource` for them) |

## Migration of existing apps and starters

- Pages and layouts without hooks: change nothing but the tsconfig
  `jsxImportSource`; `className` keeps working.
- Components with hooks or handlers: move to a `*.sprout.tsx` file, wrap in
  `sprout()`.
- `'use client'` files: become sprouts. `'use server'` actions: replaced by
  route handlers / form posts (the kit's forms already post to routes).
- RSC-specific APIs (`React.cache`, `use()` on the server, streaming
  `Suspense`): not available in `render: 'html'`; async components and
  loaders replace them.

## Phases

1. **Done:** `pledgestack-html` (renderer + security tests), `sprout()` /
   `mountSprout()`, config switch and adapter, sprout entries, first
   `pledgestack/ui` components, the `blog` starter ported.
2. Streaming (`renderToReadableStream` flushing the shell first), per-sprout JS
   budget, the UI components that need the browser, `definePage` from
   `pledgestack/html`, remaining starters. Typed routes exist now, but
   `definePage()` from `pledgestack/client` makes React elements, so it does
   not work in a `render: 'html'` app.
3. 1.0: `render: 'html'` becomes the default; `render: 'react'` and RSC stay
   available as opt-ins.

## Compiling pages

`render: 'html'` pages compile with `jsxImportSource: 'pledgestack/html'`
(the starter tsconfig sets it; the dev SSR loader, pledgepack's dev SSR
endpoint and the Vite path pass it for every file except `*.sprout.*`);
sprouts carry a `/** @jsxImportSource react */` pragma, which every compiler
honours.

Production builds do the same: since 0.5.1 pledgepack reads the per-file
pragma, then `jsxImportSource` from tsconfig
(`crates/core/src/transform/js.rs`, `jsx_import_source_for`).

## Open questions

- Decided: `render: 'html'` with `rsc: true` is a config error with a
  message; without it, `rsc` defaults to `false`.
- Sprout SSR default: on (no layout shift, works without JS) is proposed; a
  strict mode could turn server React off entirely (`sprouts: { ssr: false }`).
