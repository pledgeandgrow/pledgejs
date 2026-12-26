# pledgestack-client

Browser runtime for PledgeJS React apps: hydration, the client-side router and prefetching, `pledge()` interactive islands, form/data/offline hooks, web-vitals reporting and the dev error overlay/toolbar.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/client`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/client`. Requires Node.js >= 20.

## Usage

```tsx
import { Link, useRouter } from 'pledgestack/client';

export function Nav() {
  const router = useRouter();
  return (
    <nav>
      <Link href="/about">About</Link>
      <button onClick={() => router.navigate('/settings')}>Settings</button>
    </nav>
  );
}
```

## API

- Entries: `pledgestack/client` (everything) and `pledgestack/sprout` (the sprout runtime without React).
- Router: `RouterProvider`, `Link` (typed `href`; `prefetch` is `'intent'` by default, or `'render'`, `'visible'`, `'none'`, or a boolean), `useRouter()` (`pathname`, `params`, `query`, `navigate`, `refresh`, `back`, `forward`, `prefetch`), `usePathname`, `useSearchParams`, `route()` / `href()` for typed hrefs, `definePage(pattern, def)` for typed pages, `resolveRouteElement`.
- Sprouts: `sprout(name, Component, options?)` marks the default export of a `*.sprout.tsx` file as an interactive island (name = file name); `mountSprout` grows the instances on the page. A sprout also renders as an ordinary component inside a `render: 'react'` page. `vanillaSprout(name, { render, grow })` from `pledgestack/sprout` makes one with plain DOM code and no React.
- Prefetch: `usePrefetch`, `prefetchRoute`, `isPrefetched`, `clearPrefetchCache`.
- Hydration: `hydrate`, `render`, `initPledgeHydration`, `pledge()` and `island()` islands, selective hydration, `parseHydrationError`.
- Data: `useFetch`, `useSWR`, `useMutation`, `SWRConfigProvider`, `useInfiniteQuery`, `usePaginatedQuery`, `useOptimisticMutation`, `useSubscription`, `prefetchQuery`, `dehydrate`, `hydrateCache`; cache updates with `mutate`, `revalidatePath`, `revalidateTag`, `invalidateCache`.
- Forms and actions: `useFormAction`, `useOptimisticAction`, `useActionState`, `ActionStateForm`.
- React helpers: `SuspenseBoundary`, `Await`, `use`, `useAsyncState`, `useDeferredState`.
- Offline: `useOnlineStatus`, `useOfflineMutation`, `syncOfflineMutations`, `registerServiceWorker`.
- Metrics: `WebVitalsMonitor`, `collectMetric`, `getThresholds`.
- Dev: error overlay, fast refresh, dev toolbar.

## License

MIT
