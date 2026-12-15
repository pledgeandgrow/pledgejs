/**
 * `defineTable()` — a table from the schema, for one viewer at a time.
 *
 * The schema already says what the columns are, which can be sorted, and
 * who may read each field. `defineTable` turns that into everything
 * `<DataTable>` needs, so the model is described once:
 *
 * ```ts
 * const ordersTable = defineTable(orders, { permissions, searchFields: ['title'] });
 * // in the page loader
 * const state = ordersTable.params.parse(url.searchParams);
 * const view = await ordersTable.load(ctx, state);
 * // <DataTable {...view} state={state} params={ordersTable.params} basePath="/orders" />
 * ```
 *
 * A column the viewer may not read is absent from `columns`, from every
 * row, from the sort options and from the export. Sorting or searching on
 * it is refused rather than ignored, because the order of rows would leak
 * the hidden values.
 *
 * Server only.
 */

import { verifyCsrf } from './action';
import { CSRF_FIELD } from './constants';
import { BULK_FIELD, SELECT_FIELD, tableParams, loadTable, type TableColumn, type TableParams, type TableState } from './data-table';
import { hiddenFields, readableRow, type Viewer } from './field-visibility';
import type { OffsetPageInfo } from './pagination';
import { HttpError, type Permissions } from './permissions';
import type { AnySchema, ColumnDescriptor } from './schema';
import { GLOBAL_SCOPE, type Repository, type Scope } from './tenancy';

export interface TableOptions<P extends string> {
  /** Needed when the schema has `.readable()` fields. */
  permissions?: Permissions<P>;
  /** Columns to show, in this order (default: every column of the schema). */
  columns?: readonly string[];
  /** Label overrides by column key. */
  labels?: Record<string, string>;
  /** Fields the search box matches (default: the schema's plain string fields that are not personal data). */
  searchFields?: readonly string[];
  defaultSort?: string;
  defaultDir?: 'asc' | 'desc';
  pageSize?: number;
}

export interface TableView {
  columns: ColumnDescriptor[];
  rows: Record<string, unknown>[];
  total: number;
  pageInfo: OffsetPageInfo;
  rowKey?: string;
  /** When grouped: rows per group label across all pages. */
  groupCounts?: Record<string, number>;
}

export interface SchemaTable {
  /** URL-state definition: page, sort, direction, search, visible columns, export format. */
  readonly params: TableParams;
  /** The columns this viewer may see. */
  columns(viewer: Viewer): ColumnDescriptor[];
  /** One page (or, for an export format, every row up to the export limit) with restricted fields removed. */
  load(viewer: Viewer, state: TableState, opts?: { scope?: Scope; filters?: Record<string, unknown> }): Promise<TableView>;
}

export function defineTable<S extends AnySchema, P extends string = string>(repo: Repository<S>, options: TableOptions<P> = {}): SchemaTable {
  const schema = repo.schema;
  if (schema.restrictedFields.length && !options.permissions) {
    throw new Error(`defineTable(${schema.name}): the schema has .readable() fields, so the table needs "permissions"`);
  }
  const all = schema.tableColumns();
  const byKey = new Map(all.map((c) => [c.key, c]));
  for (const k of [...(options.columns ?? []), ...(options.searchFields ?? []), ...Object.keys(options.labels ?? {})]) {
    if (!byKey.has(k)) throw new Error(`defineTable(${schema.name}): unknown or unsupported column ${JSON.stringify(k)}`);
  }
  const chosen = (options.columns ? options.columns.map((k) => byKey.get(k)!) : all).map((c) => ({ ...c, label: options.labels?.[c.key] ?? c.label }));
  if (!chosen.length) throw new Error(`defineTable(${schema.name}): no columns`);
  const searchFields = options.searchFields
    ? [...options.searchFields]
    : all.filter((c) => (c.kind === 'string' || c.kind === 'text') && !c.pii).map((c) => c.key);
  const sortable = chosen.filter((c) => c.sortable).map((c) => c.key) as [string, ...string[]];
  if (options.defaultSort && !sortable.includes(options.defaultSort)) throw new Error(`defineTable(${schema.name}): defaultSort is not a sortable column`);
  const params = tableParams(sortable, { defaultSort: options.defaultSort ?? schema.primaryKey ?? sortable[0], defaultDir: options.defaultDir, pageSize: options.pageSize });

  const table: SchemaTable = {
    params,
    columns(viewer) {
      const hidden = new Set(hiddenFields(schema, viewer, options.permissions));
      return chosen.filter((c) => !hidden.has(c.key));
    },
    async load(viewer, state, opts = {}) {
      const hidden = new Set(hiddenFields(schema, viewer, options.permissions));
      // Row order and search hits would reveal values the viewer cannot see.
      if (hidden.has(state.sort)) throw new HttpError(403, `Forbidden: you may not sort by "${state.sort}"`);
      if (state.group && hidden.has(state.group)) throw new HttpError(403, `Forbidden: you may not group by "${state.group}"`);
      for (const k of Object.keys(opts.filters ?? {})) {
        if (hidden.has(k)) throw new HttpError(403, `Forbidden: you may not filter by "${k}"`);
      }
      const scope: Scope = opts.scope ?? viewer.tenant ?? GLOBAL_SCOPE;
      const page = await loadTable(repo, scope, state, {
        searchFields: searchFields.filter((k) => !hidden.has(k)),
        filters: opts.filters,
      });
      return {
        columns: chosen.filter((c) => !hidden.has(c.key)),
        rows: page.rows.map((r) => readableRow(schema, r, viewer, options.permissions) as Record<string, unknown>),
        total: page.total,
        pageInfo: page.pageInfo,
        rowKey: schema.primaryKey,
        ...(page.groupCounts ? { groupCounts: page.groupCounts } : {}),
      };
    },
  };
  return table;
}

/** Most rows one bulk action may name. */
export const MAX_SELECTION = 1000;

export type Selection<A extends string> =
  | { ok: true; action: A; ids: string[] }
  | { ok: false; status: number; error: string };

/**
 * Reads the POST a `<DataTable selection>` sends: checks the CSRF token,
 * that the pressed button is one of `actions`, and returns the selected row
 * ids (de-duplicated, at most `MAX_SELECTION`). The ids come from the
 * browser: load or change each one through a tenant-scoped repository, and
 * check the permission for the action, as for any other request.
 */
export async function readSelection<const A extends string>(request: Request, actions: readonly A[]): Promise<Selection<A>> {
  if (request.method !== 'POST') return { ok: false, status: 405, error: 'Method Not Allowed' };
  let data: FormData;
  try {
    data = await request.formData();
  } catch {
    return { ok: false, status: 400, error: 'Malformed body' };
  }
  if (!verifyCsrf(request, data.get(CSRF_FIELD))) return { ok: false, status: 403, error: 'Invalid CSRF token' };
  const pressed = data.get(BULK_FIELD);
  if (typeof pressed !== 'string' || !actions.includes(pressed as A)) return { ok: false, status: 400, error: 'Unknown action' };
  const ids = [...new Set(data.getAll(SELECT_FIELD).filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128))];
  if (!ids.length) return { ok: false, status: 422, error: 'Select at least one row.' };
  if (ids.length > MAX_SELECTION) return { ok: false, status: 413, error: `Select at most ${MAX_SELECTION} rows.` };
  return { ok: true, action: pressed as A, ids };
}

export type { TableColumn };
