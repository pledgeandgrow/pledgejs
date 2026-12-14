/** ROADMAP-2 goal 162: anonymous analytics — cookieless, no IP, aggregated counts only. */
import { describe, expect, it } from 'vitest';
import { openSqlite, sql } from '@pledgestack/kit';
import {
  analyticsReferrer, analyticsTableSql, createAnonymousAnalytics, memoryAnalyticsStore, normalizeAnalyticsPath, sqlAnalyticsStore, trackPageview,
} from './analytics';

const IP = '203.0.113.77';
const IP6 = '2001:db8:85a3:1:2:3:4:5';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36';
const COOKIE = 'session=s3cr3t-session-id; _ga=GA1.2.123456789.987654321';

function beacon(body: unknown, headers: Record<string, string> = {}) {
  return new Request('https://shop.example/api/analytics', {
    method: 'POST',
    headers: {
      'content-type': 'text/plain;charset=UTF-8',
      'user-agent': UA,
      cookie: COOKIE,
      'x-forwarded-for': `${IP}, 10.0.0.1`,
      'x-real-ip': IP6,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('goal 162: anonymous analytics', () => {
  it('stores no identifier: only (day, path, referrer host) counts, in a real database', async () => {
    const db = await openSqlite();
    await db.exec(analyticsTableSql());
    let t = Date.parse('2026-12-12T08:00:00Z');
    const analytics = createAnonymousAnalytics({ store: sqlAnalyticsStore(db), now: () => t });

    const responses = [
      await analytics.collect(beacon({ p: '/pricing?utm_source=mail&email=ann@example.com#top', r: 'https://news.example.org/story/123?ref=ann' })),
      await analytics.collect(beacon({ p: '/pricing', r: 'https://shop.example/' })),
      await analytics.collect(beacon({ p: '/orders/48213', r: '' })),
      await analytics.collect(beacon({ p: '/users/3f2a9c1e-1b2d-4c3e-8f9a-0b1c2d3e4f5a/settings' })),
      await analytics.collect(beacon({ p: '/u/ann%40example.com' })),
    ];
    t += 86_400_000;
    await analytics.collect(beacon({ p: '/pricing' }));

    for (const res of responses) {
      expect(res.status).toBe(204);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('cache-control')).toBe('no-store');
    }

    expect(await analytics.report()).toEqual([
      { day: '2026-12-12', path: '/orders/:id', referrer: '', views: 1 },
      { day: '2026-12-12', path: '/pricing', referrer: '', views: 1 },
      { day: '2026-12-12', path: '/pricing', referrer: 'news.example.org', views: 1 },
      { day: '2026-12-12', path: '/u/:id', referrer: '', views: 1 },
      { day: '2026-12-12', path: '/users/:id/settings', referrer: '', views: 1 },
      { day: '2026-12-13', path: '/pricing', referrer: '', views: 1 },
    ]);

    // Everything the database holds — every table, every column.
    const dump: unknown[] = [];
    for (const { name } of await db.query<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)) {
      dump.push(name, await db.query(sql`SELECT * FROM ${sql.identifier(name)}`));
    }
    const stored = JSON.stringify(dump);
    for (const secret of [IP, '203.0.113', IP6, '2001:db8', 'Mozilla', 'Chrome', 's3cr3t', 'GA1.2', '123456789', 'ann', 'utm_', '48213', '3f2a9c1e', 'story']) {
      expect(stored).not.toContain(secret);
    }
    expect(Object.keys((dump[1] as Array<Record<string, unknown>>)[0]).sort()).toEqual(['day', 'path', 'referrer', 'views']);
    await db.close();
  });

  it('the memory store keeps the same shape: counts and nothing else', async () => {
    const store = memoryAnalyticsStore();
    const analytics = createAnonymousAnalytics({ store, now: () => Date.parse('2026-01-02T00:00:00Z') });
    await analytics.collect(beacon({ p: '/a' }));
    await analytics.collect(beacon({ p: '/a' }));
    expect([...store.rows.values()]).toEqual([{ day: '2026-01-02', path: '/a', referrer: '', views: 2 }]);
    expect(await analytics.report({ from: '2026-01-03' })).toEqual([]);
  });

  it('ignores bots, junk and non-POST requests without telling the client', async () => {
    const store = memoryAnalyticsStore();
    const analytics = createAnonymousAnalytics({ store, include: (p) => !p.startsWith('/admin') });
    expect((await analytics.collect(beacon({ p: '/x' }, { 'user-agent': 'Googlebot/2.1' }))).status).toBe(204);
    expect((await analytics.collect(beacon('not json'))).status).toBe(204);
    expect((await analytics.collect(beacon({ p: 'https://evil.example/x' }))).status).toBe(204);
    expect((await analytics.collect(beacon({ p: '//evil.example/x' }))).status).toBe(204);
    expect((await analytics.collect(beacon({ p: '/admin/users' }))).status).toBe(204);
    expect((await analytics.collect(beacon('x'.repeat(5000)))).status).toBe(204);
    expect((await analytics.collect(new Request('https://shop.example/api/analytics'))).status).toBe(405);
    expect(store.rows.size).toBe(0);
  });

  it('normalises paths and referrers', () => {
    expect(normalizeAnalyticsPath('/blog/hello-world?x=1')).toBe('/blog/hello-world');
    expect(normalizeAnalyticsPath('/t/abcdefghijklmnopqrstuvwxyz012345')).toBe('/t/:id');
    expect(normalizeAnalyticsPath('/reset/Xy7_kQ9-pL2mN4vB8cD1eF')).toBe('/reset/:id');
    expect(normalizeAnalyticsPath('/%E0%A4%A')).toBeNull();
    expect(normalizeAnalyticsPath('/a%0Ab')).toBeNull();
    expect(normalizeAnalyticsPath('/' + 'ab/'.repeat(100), 50)).toHaveLength(50);
    expect(normalizeAnalyticsPath('/blog/a-very-long-post-title-from-2026')).toBe('/blog/a-very-long-post-title-from-2026');
    expect(analyticsReferrer('javascript:alert(1)')).toBe('');
    expect(analyticsReferrer('not a url')).toBe('');
    expect(analyticsReferrer('https://Shop.Example/x', 'shop.example:443')).toBe('');
    expect(analyticsReferrer(42)).toBe('');
  });

  it('trackPageview sends path and referrer only, with sendBeacon', () => {
    expect(trackPageview()).toBe(false);
    const sent: Array<[string, string]> = [];
    const g = globalThis as Record<string, unknown>;
    const saved = { navigator: g.navigator, location: g.location, document: g.document };
    Object.defineProperty(g, 'navigator', { value: { sendBeacon: (u: string, b: string) => { sent.push([u, b]); return true; } }, configurable: true });
    Object.defineProperty(g, 'location', { value: { pathname: '/pricing' }, configurable: true });
    Object.defineProperty(g, 'document', { value: { referrer: 'https://news.example.org/' }, configurable: true });
    try {
      expect(trackPageview('/api/a')).toBe(true);
      expect(sent).toEqual([['/api/a', '{"p":"/pricing","r":"https://news.example.org/"}']]);
    } finally {
      for (const [k, v] of Object.entries(saved)) Object.defineProperty(g, k, { value: v, configurable: true });
    }
  });
});
