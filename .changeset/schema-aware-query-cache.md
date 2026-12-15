---
"@pledgestack/kit": minor
---

Schema-aware query cache: no cache keys, no invalidation lists.

- **`defineQuery`:** the read-side twin of `action()`. Checks the permission, validates the input, runs the handler and answers `{ ok, data, tags }`, where `tags` are the tables and rows the handler read (`orders`, `orders:<id>`). `query.handleRequest(request, ctx)` answers a GET route.
- **`action()` revalidates what it wrote:** a successful result's `revalidate` now also lists every table and row the handler wrote through a repository. Declared tags are kept.
- **`queryRef` / `useServerQuery` / `fetchServerQuery` / `seedServerQuery`:** a typed client handle that imports only the type of the server query. The cache stores the server's tags with the data.
- **`trackData`, `trackedDatabase`, `recordRead`, `recordWrite`:** the tracker behind it. `trackedDatabase(db)` reads tables out of raw SQL, at table level.
- **`f.x().readable(permission)`:** a field only some viewers may read. `defineQuery({ output: Schema })` removes it on the server for everyone else; `readableRow` / `readableResult` / `hiddenFields` do the same by hand.
- **The cache holds one viewer at a time:** every query answer carries `scope` (`cacheScope(ctx)`: user, tenant, roles). An answer for a different scope, or a `401`, empties the client cache; answers in flight for the previous viewer are discarded. `QueryClient.setScope` / `getScope` / `reset` / `generation`.
- **Live queries:** `action({ live: liveQueries(realtime) })` announces what a successful run wrote, as tags only, on one channel per table (`liveChannels({ orders: 'orders.read' })`). `connectLiveQueries(queryClient, conn)` / `useLiveQueries(conn)` subscribe to the tables the cache holds and refetch. The action result carries `writeId` so the acting browser applies its own write once.
- **`QueryClient.setQueryTags` / `getQueryTags`**, and `invalidateTags(['orders:*'])` reaches every row tag of a table.
