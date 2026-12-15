---
"@pledgestack/kit": minor
---

Tables and forms generated from the schema, for one viewer at a time.

- **`defineTable(repo, options)`:** URL-state params, columns, rows and page info for `<DataTable>`, straight from the schema. Columns the viewer may not read (`.readable()`) are absent from the columns, the rows, the search and the export; sorting or filtering by one answers 403.
- **`schema.tableColumns()`** and **`columnsFor` / `formFieldsFor`:** column and form-field descriptors, filtered for a viewer.
- **`f.x().writable(permission)`:** field-level write permission. `action()` answers 403 when an actor without it submits the field; otherwise the field is neither read nor required for that actor, and the handler's input lacks it. The action needs `permissions`. `schema.parse` / `parseForm` take `omit`.
- **Behaviour change: `<Form schema>` validates in the browser before sending** (rendered fields only). A form that used to post and show the server's errors now shows the schema's errors without a request. The server still validates. Pass `validate={false}` to keep the old behaviour.
- **`<DataTable>` grouping, pinning, column widths and row selection**, all as URL state (`group`, `pin`, `w`) or a plain POST form, so they work without JavaScript. `<InteractiveDataTable>` / `enhanceDataTable()` add drag and keyboard resizing, select-all and a selected count. `readSelection(request, actions)` reads a bulk action on the server. `Repository.countBy` and `ListOptions.groupBy` are new; `tableParams` states gain `group`, `pin` and `w`.
- **`<DataTable>` search now keeps the rest of the table state** (visible columns, grouping, pins, widths), not only sort and direction.
- **`<DataTable cells>`:** custom cells by column key; `date` columns render as `YYYY-MM-DD` on server and client.
