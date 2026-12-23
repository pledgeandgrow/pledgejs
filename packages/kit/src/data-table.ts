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
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return String(v);
}

/** `raw` is the value `text` was made from: a negative number is no formula. */
export function csvField(text: string, raw: unknown = text): string {
  // CSV/formula injection: a cell starting with = + - @ (or tab/CR) is a
  // formula in Excel/Sheets. Prefix with an apostrophe to force text.
  const s = /^[=+\-@\t\r]/.test(text) && typeof raw !== 'number' && typeof raw !== 'bigint' && !(raw instanceof Money) ? `'${text}` : text;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: readonly TableColumn[], rows: readonly Record<string, unknown>[]): string {
  const lines = [columns.map((c) => csvField(c.label)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => csvField(formatCell(row[c.key]), row[c.key])).join(','));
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
): Promise<{ rows: Record<string, unknown>[]; total: number; pageInfo: OffsetPageInfo }> {
  const base = { sort: state.sort, dir: state.dir, q: state.q || undefined, searchFields: opts.searchFields, filters: opts.filters };
  if (state.format === 'html') {
    const p = await paginate(repo, scope, { page: state.page, pageSize: state.pageSize }, base);
    return { rows: p.items as Record<string, unknown>[], total: p.pageInfo.total, pageInfo: p.pageInfo as OffsetPageInfo };
  }
  const rows: Record<string, unknown>[] = [];
  for await (const row of paginateAll(repo, scope, base)) {
    rows.push(row as Record<string, unknown>);
    if (rows.length >= MAX_EXPORT_ROWS) break;
  }
  return { rows, total: rows.length, pageInfo: offsetPageInfo(1, Math.max(1, rows.length), rows.length) };
}

export type { SearchParamsDef };
