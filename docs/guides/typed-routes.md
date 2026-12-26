# Typed routes, search params and loaders

Routes, their params, their search params and the data a page loads are all
checked by the TypeScript compiler, end to end:

- a link to a path that is not a page, or with a missing or wrong param, does
  not compile;
- a page declares its search params once, as a schema; the page reads them
  validated and typed, and every link to the page type-checks them;
- the data a page's loader returns is the type its component receives, with
  no annotation.

Nothing here needs a code generator you run by hand or a bundler plugin: the
route types come from the files under `app/`, and the rest is inferred.

## 1. Route types come from `app/`

`pledge dev` keeps `.pledge/__pledge_route_types.d.ts` current while you add,
rename or delete pages, and `pledge build` rewrites it. To write it without
building (in CI, or before `tsc`), run:

```sh
pledge typegen
```

The scaffolded `tsconfig.json` includes the file:

```json
{ "include": ["app", "pledge.config.ts", ".pledge/__pledge_route_types.d.ts"] }
```

Every page becomes a pattern with typed params. Route groups are left out of
the URL; API routes (`route.ts`) are not pages, so they are not link targets.

| File | Pattern | Params |
|---|---|---|
| `app/page.tsx` | `/` | none |
| `app/orders/[id]/page.tsx` | `/orders/:id` | `{ id: string }` |
| `app/docs/[...path]/page.tsx` | `/docs/*path` | `{ path: string[] }` |
| `app/(admin)/users/page.tsx` | `/users` | none |

Without the file in the program (a project that has not run `pledge dev`,
`build` or `typegen` yet) every string is accepted, as before.

## 2. Typed links and navigation

`href(pattern, { params, search, hash })` builds a link from a pattern. The
pattern must be a page, params are required when the pattern has any, and
`search` is typed by the target page's schema (section 3).

<!-- docs-example: compile-only — app routes; the run below uses the same calls -->
```tsx
import { definePage, href, Link } from 'pledgestack/client';

export default definePage('/', {
  component: () => (
    <nav>
      <a href={href('/orders', { search: { sort: 'total', dir: 'desc' } })}>Largest orders</a>
      <Link href={href('/orders/:id', { params: { id: 'o-42' }, hash: 'notes' })}>Order o-42</Link>
      <Link href="/orders?page=2">Page 2</Link>
    </nav>
  ),
});
```

`<Link href>`, `redirect()` and `useRouter().navigate()` also accept a literal
or template path (`/orders/${id}`), which is matched against the patterns
segment by segment. `route(pattern, params, search)` is the positional form of
`href()`.

At run time, params are encoded (`a/b` becomes `a%2Fb`, not a new segment) and
a missing param throws; search values are written the way schemas read them
(numbers and booleans as text, dates as `YYYY-MM-DD`, arrays as repeated
keys, `undefined` left out):

```ts
import assert from 'node:assert/strict';
import { href } from 'pledgestack/client';

assert.equal(href('/orders/:id', { params: { id: 'a/b' } }), '/orders/a%2Fb');
assert.equal(
  href('/orders', { search: { page: 2, status: ['open', 'paid'], q: undefined } }),
  '/orders?page=2&status=open&status=paid',
);
assert.throws(() => href('/orders/:id', { params: { id: '' } }), /missing param "id"/);
```

## 3. Search params as validated state

A page declares its search params with `defineSearchParams` from
`pledgestack/kit` (the same schema `<DataTable>`, `apiRoute()` and
`useSearchParams()` use) and exports it as `search`. `definePage()` hands the
component the parsed values:

<!-- docs-example: compile-only — a page module, rendered by the framework -->
```tsx
import { defineSearchParams, sp } from 'pledgestack/kit';
import { definePage, href } from 'pledgestack/client';

export const search = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  sort: sp.enum(['created', 'total'] as const).default('created'),
  status: sp.array(sp.enum(['open', 'paid'] as const)),
  q: sp.string({ max: 100 }).optional(),
});

export default definePage('/orders', {
  search,
  component: ({ search }) => (
    // search.page: number, search.sort: 'created' | 'total', search.status: ('open' | 'paid')[]
    <a href={href('/orders', { search: { ...search, page: search.page + 1 } })}>Next page</a>
  ),
});
```

Exporting the schema as `search` is what registers it: the generated route
types point at that export, so `href('/orders', { search: { sort: 'price' } })`
fails to compile anywhere in the app. (A page may link to itself: the registry
references only the `search` export, so there is no type cycle.)

### Invalid search params in a request

A page never sees an unvalidated value. For a page request the behaviour is
defined and the same everywhere:

| In the URL | The page gets |
|---|---|
| a valid value | the decoded value (`?page=2` → `2`) |
| a missing key | the param's default (`.default()`), `undefined` for `.optional()`, `[]` for arrays, else the zero value |
| an invalid value (`?page=-4`, `?sort=<script>`, a string over 1024 characters) | the default, as if it were missing |
| invalid items in a repeated key (`?status=paid&status=refunded`) | the valid items only (`['paid']`) |
| an unknown key (`?admin=1`) | nothing: it is dropped |

The response is the page, rendered with the defaults (status 200): a stale or
hand-edited bookmark still opens. API routes are stricter: `apiRoute({ query })`
or `Schema.parseOrThrow()` answer a JSON 400 naming the bad keys (values are
not echoed).

```ts
import assert from 'node:assert/strict';
import { defineSearchParams, sp } from 'pledgestack/kit';

const search = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  status: sp.array(sp.enum(['open', 'paid'] as const)),
});

assert.deepEqual(search.parse('page=-4&status=paid&status=refunded&admin=1'), { page: 1, status: ['paid'] });
assert.equal(search.validate('page=-4').ok, false); // what API routes use: a 400
```

## 4. Loaders: typed data without annotations

A `loader` runs on the server before the component renders, with the typed
params and the validated search params. Whatever it returns (awaited) is the
component's `data`:

<!-- docs-example: compile-only — a page module, rendered by the framework -->
```tsx
import { definePage, href } from 'pledgestack/client';

export const hydration = 'none';

export default definePage('/orders/:id', {
  async loader({ params }) {
    const lines = [{ sku: 'A-1', qty: 2 }];
    return { id: params.id, lines, placedOn: new Date() };
  },
  component: ({ data }) => (
    <article>
      <h1>Order {data.id}</h1>
      <p>{data.lines.reduce((n, l) => n + l.qty, 0)} items, placed {data.placedOn.toDateString()}</p>
      <a href={href('/orders')}>All orders</a>
    </article>
  ),
});
```

`data.lines[0].qty` is a `number` and `data.nope` is a compile error. The
dashboard starter (`create-pledge-app --template dashboard`) is written this
way: `app/orders/page.tsx` loads its table through `loadTable()` with the
page's `search`, and the overview links to it with typed search params.

Loaders are server code (they read the session, the database, secrets). A
page with a loader is a server page: use `export const hydration = 'none'`, or
`'islands'` when it has interactive parts, which go in sprouts
(`*.sprout.tsx`) or islands. Rendering one in the browser throws a
clear error rather than running the loader there. Pages with a loader or a
search schema are rendered per request, never prerendered at build time.

`definePage()` makes a React page. An app with `render: 'html'` cannot use it
yet: its pages are plain functions of `params` and `searchParams`, checked with
`export const input` ([checked request input](../security.md#checked-request-input)).

## 5. What fails to compile

<!-- docs-example: skip — these lines are errors on purpose; each is an @ts-expect-error case in typetests/typed-routes.typetest.tsx -->
```tsx
href('/order');                                          // no such route
href('/orders/:id');                                     // params missing
href('/orders/:id', { params: {} });                     // id missing
href('/orders/:id', { params: { id: 42 } });             // id is a string
href('/orders/:id', { params: { id, slug: 'x' } });      // unknown param
href('/docs/*path', { params: { path: 'a/b' } });        // catch-alls take segments
href('/orders', { search: { page: '2' } });              // page is a number
href('/orders', { search: { sort: 'price' } });          // not one of the sort values
href('/orders', { search: { limit: 10 } });              // not in the page's schema
<Link href="/blgo/hello">…</Link>;                       // no such route
navigate('/ordrs');                                      // no such route
definePage('/nope', { component: () => null });          // not a page
definePage('/orders/:id', { loader: ({ params }) => params.slug, component }); // no slug param
```

Inside a page, `data.<key>` must be something the loader returned, and
`search.<key>` something the schema declares. `pledge typegen`, `dev` and
`build` also check that each `definePage()` pattern is the route of the file
it is in (`definePage('/order')` in `app/orders/page.tsx` fails the build).

## How it compares

| | PledgeJS | TanStack Router |
|---|---|---|
| Route tree | file system (`app/`), types generated by `pledge dev` / `build` / `typegen` | file system or code, types generated by its plugin or CLI |
| Typed params, links, navigation | `href()`, `<Link>`, `navigate()`, `redirect()` | `<Link to params>`, `navigate()`, `redirect()` |
| Search params | one `defineSearchParams` schema per page, validated on the server and the client; invalid values fall back to defaults | `validateSearch` per route; errors go to the route's error component |
| Loaders | server-only, data inferred into the component | client and server, data inferred |
