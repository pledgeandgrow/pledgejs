---
"@pledgestack/kit": minor
---

Pagination primitives: `paginate()` (offset or keyset cursor), `paginateAll()`, `pageParams()` / `cursorParams()` and `pageHref()`, used by `loadTable`/`<DataTable>`, the streaming exports and `apiRoute({ output: paged(Schema) })`. Repositories support `cursor` paging (`CursorError` on a bad cursor) and break sort ties by the primary key.
