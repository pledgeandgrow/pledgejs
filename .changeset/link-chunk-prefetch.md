---
"pledgestack-client": minor
---

`<Link>` prefetch now also preloads the target route's module chunks (on hover/focus or when visible), within a budget (`setPrefetchBudget`) and never on data-saver or 2g connections.
