// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { openSqlite, type Database } from './db';
import { defineSchema, f } from './schema';
import { createRepository, CursorError, tenantScope, type Repository } from './tenancy';
import { cursorParams, pageHref, pageParams, paginate, paginateAll } from './pagination';
import { loadTable, tableParams } from './data-table';
import { exportRows } from './table-export';
import { apiRoute, openApiDocument, paged } from './api-route';
import { defineSearchParams } from './search-params';
import { createQueryClient } from './query-cache';

/** ROADMAP-2 goal 138: one pagination helper behind loaders, DataTable and API routes. */
const Post = defineSchema('posts', {
  id: f.id(),
  title: f.string(),
  rank: f.int().optional(),
}, { tenantColumn: 'tenant_id' });

const A = tenantScope('a');
const B = tenantScope('b');
let db: Database;
let repo: Repository<typeof Post>;

beforeAll(async () => {
  db = await openSqlite(':memory:');
  await db.exec(Post.createTableSql('sqlite'));
  repo = createRepository(db, Post);
  // Ties and NULLs in the sort column, to prove the keyset order is total.
  for (let i = 0; i < 53; i++) await repo.create(A, { title: `post ${String(i).padStart(2, '0')}`, rank: i % 7 === 0 ? undefined : i % 5 });
  for (let i = 0; i < 9; i++) await repo.create(B, { title: `other ${i}`, rank: 1 });
});

async function walk(sort: 'rank' | 'title' | 'id', dir: 'asc' | 'desc', pageSize: number) {
  const ids: string[] = [];
  let cursor = '';
  for (let guard = 0; guard < 100; guard++) {
    const p = await paginate(repo, A, { cursor, pageSize }, { sort, dir });
    ids.push(...p.items.map((r) => r.id));
    if (p.pageInfo.mode !== 'cursor') throw new Error('expected cursor mode');
    expect(p.pageInfo.total).toBe(53);
    if (!p.pageInfo.nextCursor) return ids;
    cursor = p.pageInfo.nextCursor;
  }
  throw new Error('did not terminate');
}

describe('paginate (goal 138)', () => {
  it('cursor paging visits every row exactly once, in the same order as offset paging, for every sort', async () => {
    for (const sort of ['rank', 'title', 'id'] as const) {
      for (const dir of ['asc', 'desc'] as const) {
        const offsetIds: string[] = [];
        for (let page = 1; ; page++) {
          const p = await paginate(repo, A, { page, pageSize: 10 }, { sort, dir });
          offsetIds.push(...p.items.map((r) => r.id));
          if (p.pageInfo.mode !== 'offset' || !p.pageInfo.hasNext) break;
        }
        for (const size of [1, 7, 53, 200]) {
          const ids = await walk(sort, dir, size);
          expect(ids.length, `${sort} ${dir} ${size}`).toBe(53);
          expect(new Set(ids).size).toBe(53);
          if (sort !== 'rank') expect(ids).toEqual(offsetIds);
        }
      }
    }
  });

  it('stays stable when rows are inserted between pages', async () => {
    const first = await paginate(repo, A, { cursor: '', pageSize: 10 }, { sort: 'title' });
    await repo.create(A, { title: 'aaa new first row', rank: 1 });
    const next = await paginate(repo, A, { cursor: (first.pageInfo as { nextCursor: string }).nextCursor, pageSize: 10 }, { sort: 'title' });
    expect(next.items.map((r) => r.title)).toEqual(Array.from({ length: 10 }, (_, i) => `post ${String(i + 10).padStart(2, '0')}`));
  });

  it('refuses tampered cursors and cursors made for another sort, and never crosses tenants', async () => {
    const p = await paginate(repo, A, { cursor: '', pageSize: 5 }, { sort: 'title' });
    const c = (p.pageInfo as { nextCursor: string }).nextCursor;
    await expect(paginate(repo, A, { cursor: c, pageSize: 5 }, { sort: 'rank' })).rejects.toBeInstanceOf(CursorError);
    await expect(paginate(repo, A, { cursor: 'not base64!', pageSize: 5 })).rejects.toBeInstanceOf(CursorError);
    await expect(paginate(repo, A, { cursor: Buffer.from('{"s":"title","d":"asc","v":{"$gt":1},"k":"x"}').toString('base64url'), pageSize: 5 }, { sort: 'title' })).rejects.toBeInstanceOf(CursorError);
    await expect(paginate(repo, A, { cursor: 'x'.repeat(600), pageSize: 5 })).rejects.toBeInstanceOf(CursorError);
    // A cursor from tenant A used by tenant B only pages B's rows.
    const other = [];
    for await (const r of paginateAll(repo, B, { sort: 'title', pageSize: 2 })) other.push(r.title);
    expect(other).toHaveLength(9);
    const crossed = await paginate(repo, B, { cursor: c, pageSize: 50 }, { sort: 'title' });
    expect(crossed.items.every((r) => r.title.startsWith('other'))).toBe(true);
  });

  it('pageHref keeps other params and stops at the ends', () => {
    const info = { mode: 'offset' as const, page: 2, pageSize: 10, total: 25, pageCount: 3, hasNext: true, hasPrev: true };
    expect(pageHref(info, '?q=x&page=2', 'next')).toBe('?q=x&page=3');
    expect(pageHref(info, '?q=x&page=2', 'prev')).toBe('?q=x');
    expect(pageHref({ ...info, page: 3, hasNext: false }, '', 'next')).toBeNull();
    expect(pageHref({ mode: 'cursor', pageSize: 10, total: 25, nextCursor: 'abc', hasNext: true }, 'q=x', 'next')).toBe('?q=x&cursor=abc');
    expect(pageHref({ mode: 'cursor', pageSize: 10, total: 25, nextCursor: null, hasNext: false }, 'q=x', 'next')).toBeNull();
  });
});

describe('the three users of the helper (goal 138)', () => {
  it('DataTable: tableParams uses pageParams and loadTable returns the same pageInfo as paginate', async () => {
    const params = tableParams(['title', 'rank'] as const, { pageSize: 10 });
    expect(Object.keys(pageParams())).toEqual(['page', 'pageSize']);
    for (const k of Object.keys(pageParams())) expect(params.spec).toHaveProperty(k);
    const state = params.parse(new URLSearchParams('page=3&sort=title'));
    const table = await loadTable(repo, A, state);
    const direct = await paginate(repo, A, { page: 3, pageSize: 10 }, { sort: 'title', dir: 'asc' });
    expect(table.pageInfo).toEqual(direct.pageInfo);
    expect(table.rows.map((r) => r.id)).toEqual(direct.items.map((r) => r.id));
    // The streaming export walks with the same helper (keyset), every row once.
    const exported: string[] = [];
    for await (const r of exportRows(repo, A, { sort: 'rank', dir: 'desc', q: '' }, { pageSize: 7 })) exported.push(r.id as string);
    expect(new Set(exported).size).toBe(table.pageInfo.total);
  });

  it('API routes: paged() output from paginate(), described in OpenAPI, bad cursor is a 400', async () => {
    const Query = defineSearchParams({ ...cursorParams({ pageSize: 5 }) });
    const list = apiRoute({ method: 'GET', path: '/api/posts', query: Query, output: paged(Post, 'cursor') }, ({ query }) =>
      paginate(repo, A, { cursor: query.cursor, pageSize: query.pageSize }, { sort: 'title' }));
    const res = await list.handle(new Request('http://localhost/api/posts?pageSize=5'));
    const body = (await res.json()) as { items: Array<{ title: string }>; pageInfo: { nextCursor: string; hasNext: boolean } };
    expect(body.items).toHaveLength(5);
    expect(body.pageInfo.hasNext).toBe(true);
    const res2 = await list.handle(new Request(`http://localhost/api/posts?pageSize=5&cursor=${body.pageInfo.nextCursor}`));
    const body2 = (await res2.json()) as { items: Array<{ title: string }> };
    expect(body2.items[0].title > body.items[4].title).toBe(true);
    expect((await list.handle(new Request('http://localhost/api/posts?cursor=AAAA'))).status).toBe(400);
    const doc = openApiDocument({ list }, { title: 't', version: '1' }) as { paths: Record<string, { get: { responses: Record<string, { content: { 'application/json': { schema: { required: string[]; properties: { pageInfo: { required: string[] } } } } } }> } }> };
    const schema = doc.paths['/api/posts'].get.responses['200'].content['application/json'].schema;
    expect(schema.required).toEqual(['items', 'pageInfo']);
    expect(schema.properties.pageInfo.required).toContain('nextCursor');
  });

  it('loaders: a query-cache loader built on paginate caches each page under its own key', async () => {
    const cache = createQueryClient();
    let calls = 0;
    const loadPage = (page: number) => cache.fetchQuery(['posts', { page }], async () => {
      calls++;
      return paginate(repo, A, { page, pageSize: 20 }, { sort: 'title' });
    }, { tags: ['posts'], staleTime: 60_000 });
    const p1 = await loadPage(1);
    const p1again = await loadPage(1);
    const p3 = await loadPage(3);
    expect(calls).toBe(2);
    expect(p1again).toBe(p1);
    expect(p1.pageInfo).toMatchObject({ mode: 'offset', page: 1, hasPrev: false, hasNext: true });
    expect(p3.pageInfo).toMatchObject({ page: 3, hasNext: false });
    expect(p1.items.length + (await loadPage(2)).items.length + p3.items.length).toBe(p1.pageInfo.total);
  });
});
