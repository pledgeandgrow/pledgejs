/**
 * DataTable server side (ROADMAP goal 68): URL-state params, repository
 * loading with server pagination/sort/filter, and CSV export. The React
 * component lives in `@pledgestack/kit/react`.
 */

import { Money } from './money';
import { defineSearchParams, sp, type InferSearchParams, type SearchParamsDef } from './search-params';
import type { Repository, Scope } from './tenancy';
import type { AnySchema } from './schema';

export function tableParams<const C extends readonly [string, ...string[]]>(
  sortable: C,
  opts: { defaultSort?: C[number]; defaultDir?: 'asc' | 'desc'; pageSize?: number } = {},
) {
  return defineSearchParams({
    page: sp.int({ min: 1, max: 1_000_000 }).default(1),
    pageSize: sp.int({ min: 1, max: 200 }).default(opts.pageSize ?? 20),
    sort: sp.enum(sortable).default(opts.defaultSort ?? sortable[0]),
    dir: sp.enum(['asc', 'desc'] as const).default(opts.defaultDir ?? 'asc'),
    q: sp.string({ max: 200 }).default(''),
    format: sp.enum(['html', 'csv', 'xlsx'] as const).default('html'),
    /** Visible column keys (ROADMAP-2 goal 131); empty = all. */
    cols: sp.array(sp.string({ max: 64 })),
  });
}

export type TableParams = ReturnType<typeof tableParams>;
export type TableState = InferSearchParams<TableParams['spec']>;

export interface TableColumn {
  key: string;
  label: string;
  sortable?: boolean;
}

/** Visible columns: `cols` from the URL (known keys only, in table order), or all (goal 131). */
export function visibleColumns<C extends TableColumn>(columns: readonly C[], state: { cols?: readonly string[] }): C[] {
  const want = new Set(state.cols ?? []);
  const shown = columns.filter((c) => want.has(c.key));
  return shown.length ? shown : [...columns];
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
): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const base = { sort: state.sort, dir: state.dir, q: state.q || undefined, searchFields: opts.searchFields, filters: opts.filters };
  if (state.format === 'html') {
    const r = await repo.list(scope, { ...base, page: state.page, pageSize: state.pageSize });
    return { rows: r.rows as Record<string, unknown>[], total: r.total };
  }
  const rows: Record<string, unknown>[] = [];
  let total = 0;
  for (let page = 1; rows.length < MAX_EXPORT_ROWS; page++) {
    const r = await repo.list(scope, { ...base, page, pageSize: 200 });
    total = r.total;
    rows.push(...(r.rows as Record<string, unknown>[]));
    if (r.rows.length < 200) break;
  }
  return { rows: rows.slice(0, MAX_EXPORT_ROWS), total };
}

export type { SearchParamsDef };
