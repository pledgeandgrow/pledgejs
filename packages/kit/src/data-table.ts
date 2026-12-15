/**
 * DataTable server side (ROADMAP goal 68): URL-state params, repository
 * loading with server pagination/sort/filter, and CSV export. The React
 * component lives in `@pledgestack/kit/react`.
 */

import { Money } from './money';
import { defineSearchParams, sp, type InferSearchParams, type SearchParamsDef } from './search-params';
import type { Repository, Scope } from './tenancy';
import type { AnySchema } from './schema';
import { offsetPageInfo, pageParams, paginate, paginateAll, type OffsetPageInfo } from './pagination';

export function tableParams<const C extends readonly [string, ...string[]]>(
  sortable: C,
  opts: { defaultSort?: C[number]; defaultDir?: 'asc' | 'desc'; pageSize?: number } = {},
) {
  return defineSearchParams({
    // The shared pagination params (ROADMAP-2 goal 138).
    ...pageParams({ pageSize: opts.pageSize }),
    sort: sp.enum(sortable).default(opts.defaultSort ?? sortable[0]),
    dir: sp.enum(['asc', 'desc'] as const).default(opts.defaultDir ?? 'asc'),
    q: sp.string({ max: 200 }).default(''),
    format: sp.enum(['html', 'csv', 'xlsx'] as const).default('html'),
    /** Visible column keys (ROADMAP-2 goal 131); empty = all. */
    cols: sp.array(sp.string({ max: 64 })),
    /** Column the rows are grouped by; empty = no grouping. */
    group: sp.string({ max: 64 }).default(''),
    /** Columns pinned to the left edge, in table order. */
    pin: sp.array(sp.string({ max: 64 })),
    /** Column widths as `key:pixels`. */
    w: sp.array(sp.string({ max: 80 })),
  });
}

export type TableParams = ReturnType<typeof tableParams>;
export type TableState = InferSearchParams<TableParams['spec']>;

export interface TableColumn {
  key: string;
  label: string;
  sortable?: boolean;
  /** Field kind, from `schema.tableColumns()`: picks the cell format. */
  kind?: string;
}

/** Text for a cell of a column of `kind`: dates as `YYYY-MM-DD`, the rest as `formatCell`. */
export function formatCellAs(kind: string | undefined, v: unknown): string {
  if (kind === 'date' && v !== undefined && v !== null) {
    const d = v instanceof Date ? v : new Date(String(v));
    // Fixed format: the server and the browser must render the same text.
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return formatCell(v);
}

/** Visible columns: `cols` from the URL (known keys only, in table order), or all (goal 131). */
export function visibleColumns<C extends TableColumn>(columns: readonly C[], state: { cols?: readonly string[] }): C[] {
  const want = new Set(state.cols ?? []);
  const shown = columns.filter((c) => want.has(c.key));
  return shown.length ? shown : [...columns];
}

/** Form field carrying the selected row ids (one per checked row). */
export const SELECT_FIELD = 'ids';
/** Form field carrying which bulk-action button was pressed. */
export const BULK_FIELD = '_bulk';
/** URL parameter holding column widths. */
export const WIDTH_PARAM = 'w';
export const MIN_COLUMN_WIDTH = 48;
export const MAX_COLUMN_WIDTH = 960;
/** Width assumed for a pinned column that has none set (offsets need a number). */
export const DEFAULT_PINNED_WIDTH = 160;

/** Widths from the URL (`w=title:240`), clamped; unknown keys and bad numbers are dropped. */
export function columnWidths(columns: readonly TableColumn[], state: { w?: readonly string[] }): Record<string, number> {
  const known = new Set(columns.map((c) => c.key));
  const out: Record<string, number> = {};
  for (const entry of state.w ?? []) {
    const i = entry.lastIndexOf(':');
    const key = entry.slice(0, i);
    const px = Number(entry.slice(i + 1));
    if (i > 0 && known.has(key) && Number.isFinite(px)) out[key] = Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(px)));
  }
  return out;
}

/** Columns with the pinned ones first (table order kept within each part), and the pinned keys. */
export function orderPinned<C extends TableColumn>(columns: readonly C[], state: { pin?: readonly string[] }): { columns: C[]; pinned: string[] } {
  const want = new Set(state.pin ?? []);
  const pinned = columns.filter((c) => want.has(c.key));
  return { columns: [...pinned, ...columns.filter((c) => !want.has(c.key))], pinned: pinned.map((c) => c.key) };
}

export interface RowGroup<R> {
  /** Text of the group's value (`formatCellAs`), `''` for empty. */
  label: string;
  rows: R[];
}

/** Splits rows into runs of equal `key` value. Rows must already be ordered by that column. */
export function groupRows<R extends Record<string, unknown>>(rows: readonly R[], key: string, kind?: string): RowGroup<R>[] {
  const groups: RowGroup<R>[] = [];
  for (const row of rows) {
    const label = formatCellAs(kind, row[key]);
    const last = groups.at(-1);
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  }
  return groups;
}

/** Plain-text rendering used by CSV and the default table cell. */
export function formatCell(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (v instanceof Money) return v.toDecimal();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return String(v);
}

function csvField(raw: string): string {
  // CSV/formula injection: a cell starting with = + - @ (or tab/CR) is a
  // formula in Excel/Sheets. Prefix with an apostrophe to force text.
  const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: readonly TableColumn[], rows: readonly Record<string, unknown>[]): string {
  const lines = [columns.map((c) => csvField(c.label)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => csvField(formatCell(row[c.key]))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

export function csvResponse(csv: string, filename: string): Response {
  const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'export';
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${safe.endsWith('.csv') ? safe : `${safe}.csv`}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** Maximum rows a CSV export reads (paged through the repository). */
export const MAX_EXPORT_ROWS = 10_000;

/**
 * Loads a table page (or, for `format=csv`, every row up to
 * MAX_EXPORT_ROWS) through a tenant-scoped repository.
 */
export async function loadTable<S extends AnySchema>(
  repo: Repository<S>,
  scope: Scope,
  state: TableState,
  opts: { searchFields?: string[]; filters?: Record<string, unknown> } = {},
): Promise<{ rows: Record<string, unknown>[]; total: number; pageInfo: OffsetPageInfo; groupCounts?: Record<string, number> }> {
  const base = { sort: state.sort, dir: state.dir, q: state.q || undefined, searchFields: opts.searchFields, filters: opts.filters };
  if (state.format === 'html') {
    const group = groupField(repo.schema, state.group);
    if (!group) {
      const p = await paginate(repo, scope, { page: state.page, pageSize: state.pageSize }, base);
      return { rows: p.items as Record<string, unknown>[], total: p.pageInfo.total, pageInfo: p.pageInfo as OffsetPageInfo };
    }
    // Grouped: the database orders by the group column, then by the chosen
    // sort, so groups stay together and in order across pages.
    const p = await paginate(repo, scope, { page: state.page, pageSize: state.pageSize }, { ...base, groupBy: group });
    const kind = repo.schema.fields[group].config.kind as string;
    const rows = p.items as Record<string, unknown>[];
    const groupCounts: Record<string, number> = {};
    for (const c of await repo.countBy(scope, group, { q: base.q, searchFields: base.searchFields, filters: base.filters })) {
      const label = formatCellAs(kind, c.value);
      groupCounts[label] = (groupCounts[label] ?? 0) + c.count;
    }
    return { rows, total: p.pageInfo.total, pageInfo: p.pageInfo as OffsetPageInfo, groupCounts };
  }
  const rows: Record<string, unknown>[] = [];
  for await (const row of paginateAll(repo, scope, base)) {
    rows.push(row as Record<string, unknown>);
    if (rows.length >= MAX_EXPORT_ROWS) break;
  }
  return { rows, total: rows.length, pageInfo: offsetPageInfo(1, Math.max(1, rows.length), rows.length) };
}

/** `name` when it is a field the repository can group by, else undefined. */
function groupField(schema: AnySchema, name: string | undefined): string | undefined {
  if (!name || !schema.fieldNames.includes(name)) return undefined;
  const c = schema.fields[name].config;
  return c.encrypted || c.kind === 'object' || c.kind === 'array' ? undefined : name;
}

export type { SearchParamsDef };
