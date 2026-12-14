/**
 * Pagination primitives (ROADMAP-2 goal 138), one helper for loaders,
 * DataTable and API routes:
 *
 *   - `pageParams()` / `cursorParams()`: the URL params, validated like any
 *     search params (`page` + `pageSize`, or `cursor` + `pageSize`);
 *   - `paginate(repo, scope, request, opts)`: runs the tenant-scoped
 *     repository query and returns `{ items, pageInfo }`;
 *   - `pageInfo` says where you are (offset: page/pageCount; cursor:
 *     nextCursor) and `pageHref()` builds the link to another page.
 *
 * Offset paging suits tables with page numbers; cursor (keyset) paging is
 * stable while rows are added and stays fast at any depth (feeds, APIs,
 * exports).
 */

import type { ListOptions, Repository, Scope } from './tenancy';
import type { AnySchema, InferRow } from './schema';
import { sp } from './search-params';

/** Same bound as the repository's (`tenancy.ts`); kept here so this module stays browser-safe. */
const MAX_PAGE_SIZE = 200;

export type OffsetPageInfo = {
  mode: 'offset';
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  hasNext: boolean;
  hasPrev: boolean;
};

export type CursorPageInfo = {
  mode: 'cursor';
  pageSize: number;
  total: number;
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
  hasNext: boolean;
};

export type PageInfo = OffsetPageInfo | CursorPageInfo;

export interface Page<T> {
  items: T[];
  pageInfo: PageInfo;
}

export type PageRequest = { page: number; pageSize: number; cursor?: undefined } | { cursor: string; pageSize: number; page?: undefined };

/** Offset paging params: `page` (1-based) and `pageSize`. Spread into `defineSearchParams`. */
export function pageParams(opts: { pageSize?: number; maxPageSize?: number } = {}) {
  const max = Math.min(opts.maxPageSize ?? MAX_PAGE_SIZE, MAX_PAGE_SIZE);
  return {
    page: sp.int({ min: 1, max: 1_000_000 }).default(1),
    pageSize: sp.int({ min: 1, max }).default(Math.min(opts.pageSize ?? 20, max)),
  };
}

/** Cursor paging params: `cursor` (opaque, empty = first page) and `pageSize`. */
export function cursorParams(opts: { pageSize?: number; maxPageSize?: number } = {}) {
  const max = Math.min(opts.maxPageSize ?? MAX_PAGE_SIZE, MAX_PAGE_SIZE);
  return {
    cursor: sp.string({ max: 512 }).default(''),
    pageSize: sp.int({ min: 1, max }).default(Math.min(opts.pageSize ?? 20, max)),
  };
}

export function offsetPageInfo(page: number, pageSize: number, total: number): OffsetPageInfo {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  return { mode: 'offset', page, pageSize, total, pageCount, hasNext: page < pageCount, hasPrev: page > 1 };
}

/**
 * Lists one page of `repo` in `scope`. `request` is the parsed URL state
 * (`pageParams()` or `cursorParams()`); `opts` the sort/filter/search.
 * A bad cursor throws `CursorError` (status 400).
 */
export async function paginate<S extends AnySchema>(
  repo: Repository<S>,
  scope: Scope,
  request: PageRequest,
  opts: Omit<ListOptions, 'page' | 'pageSize' | 'cursor' | 'count'> = {},
): Promise<Page<InferRow<S>>> {
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(request.pageSize)));
  if (request.cursor !== undefined) {
    const r = await repo.list(scope, { ...opts, pageSize, cursor: request.cursor });
    const nextCursor = r.nextCursor ?? null;
    return { items: r.rows, pageInfo: { mode: 'cursor', pageSize, total: r.total, nextCursor, hasNext: nextCursor !== null } };
  }
  const r = await repo.list(scope, { ...opts, page: request.page, pageSize });
  return { items: r.rows, pageInfo: offsetPageInfo(r.page, pageSize, r.total) };
}

/** Walks every page with cursor paging (exports, jobs). */
export async function* paginateAll<S extends AnySchema>(
  repo: Repository<S>,
  scope: Scope,
  opts: Omit<ListOptions, 'page' | 'pageSize' | 'cursor' | 'count'> & { pageSize?: number } = {},
): AsyncGenerator<InferRow<S>> {
  const { pageSize = MAX_PAGE_SIZE, ...rest } = opts;
  const size = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(pageSize)));
  let cursor = '';
  for (;;) {
    // No COUNT per page: a full walk would otherwise count the table N/pageSize times.
    const r = await repo.list(scope, { ...rest, pageSize: size, cursor, count: false });
    yield* r.rows;
    if (!r.nextCursor) return;
    cursor = r.nextCursor;
  }
}

/**
 * The query string for another page, keeping the other params:
 * `pageHref(info, location.search, 'next')` → `?q=x&page=3` (or `cursor=…`).
 * Returns null when there is no such page.
 */
export function pageHref(info: PageInfo, search: string | URLSearchParams, to: 'next' | 'prev' | 'first' | number): string | null {
  const qs = new URLSearchParams(search);
  if (info.mode === 'cursor') {
    if (to === 'first') qs.delete('cursor');
    else if (to === 'next' && info.nextCursor) qs.set('cursor', info.nextCursor);
    else return null;
  } else {
    const target = to === 'next' ? info.page + 1 : to === 'prev' ? info.page - 1 : to === 'first' ? 1 : to;
    if (!Number.isInteger(target) || target < 1 || target > info.pageCount || target === info.page) return null;
    if (target === 1) qs.delete('page');
    else qs.set('page', String(target));
  }
  const s = qs.toString();
  return s ? `?${s}` : '?';
}
