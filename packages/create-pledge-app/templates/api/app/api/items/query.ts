import type { ItemRow } from './store';

const SORT = ['created_at', 'updated_at', 'name'] as const;

export interface ListQuery {
  limit: number;
  offset: number;
  done?: boolean;
  q: string;
  sort: (typeof SORT)[number];
  descending: boolean;
}

/** The query string as a schema: `ListParams.parse(url.searchParams)`. */
export const ListParams = { parse: parseListQuery };

/**
 * The query string of GET /api/items. A mistake is an error, not a silent
 * default: `?limit=abc` or `?don=true` would otherwise return the wrong list.
 */
function parseListQuery(params: URLSearchParams): { ok: true; value: ListQuery } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const known = ['limit', 'offset', 'done', 'q', 'sort'];
  for (const name of params.keys()) {
    if (!known.includes(name)) errors[name] = `Unknown parameter. Known: ${known.join(', ')}`;
  }
  const int = (name: string, fallback: number, min: number, max: number) => {
    const raw = params.get(name);
    if (raw === null) return fallback;
    const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
    if (n >= min && n <= max) return n;
    errors[name] = `Must be a whole number from ${min} to ${max}`;
    return fallback;
  };
  const limit = int('limit', 20, 1, 100);
  const offset = int('offset', 0, 0, 999_999_999);
  const done = params.get('done');
  if (done !== null && done !== 'true' && done !== 'false') errors.done = 'Must be true or false';
  const rawSort = params.get('sort') ?? 'created_at';
  const sort = SORT.find((s) => s === rawSort.replace(/^-/, ''));
  if (!sort) errors.sort = `Must be one of: ${SORT.join(', ')}, with a minus in front for the reverse order`;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { limit, offset, done: done === null ? undefined : done === 'true', q: params.get('q') ?? '', sort: sort!, descending: rawSort.startsWith('-') },
  };
}

export function applyQuery(all: ItemRow[], query: ListQuery): ItemRow[] {
  const q = query.q.toLowerCase();
  const found = all.filter((item) => (query.done === undefined || item.done === query.done) && item.name.toLowerCase().includes(q));
  // The sort is stable: items with the same value stay in the order they were created.
  found.sort((a, b) => (query.sort === 'name' ? a.name.localeCompare(b.name, 'en') : a[query.sort] < b[query.sort] ? -1 : a[query.sort] > b[query.sort] ? 1 : 0));
  return query.descending ? found.reverse() : found;
}

/** The Link header (RFC 8288) with the pages around this one. */
export function pageLinks(url: URL, query: ListQuery, total: number): string {
  const link = (offset: number, rel: string) => {
    const params = new URLSearchParams(url.search);
    params.set('limit', String(query.limit));
    params.set('offset', String(offset));
    return `<${url.pathname}?${params}>; rel="${rel}"`;
  };
  const links = [];
  if (query.offset > 0) links.push(link(Math.max(0, query.offset - query.limit), 'prev'));
  if (query.offset + query.limit < total) links.push(link(query.offset + query.limit, 'next'));
  return links.join(', ');
}
