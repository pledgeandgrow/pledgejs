---
"@pledgestack/kit": minor
---

Data layer: `defineLoader()` / `useLoader()` (cached by key, de-duplicated, stale-while-revalidate with `isFetching`, refetch on window focus past `staleTime`); query tags, so an action's `revalidate: ['orders']` refreshes every loader tagged `orders`; optimistic updates with rollback via `queryClient.mutate()`, `<Form optimistic>` and `useOptimisticMutation()`. `action()` also accepts FormData from another realm.
