/** app/robots.ts, app/sitemap.ts, app/feed.ts, redirects, previews and instrumentation, through the real server. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EL, get, handlerFor, serve, testApp, type TestApp } from '../../../test/app';
import { isKeptOutOfSearch } from './security-headers';

const apps: TestApp[] = [];
const make = (...args: Parameters<typeof testApp>) => { const a = testApp(...args); apps.push(a); return a; };
afterEach(() => { for (const a of apps.splice(0)) a.remove(); vi.restoreAllMocks(); });

const PAGE = `${EL}export default () => el('p', { children: 'home' });`;
const site = { siteUrl: 'https://acme.test' };
const text = async (app: TestApp, path: string) => String((await handlerFor(app)(get(path))).body);

describe('robots', () => {
  it('app/robots.ts sets the groups; the sitemap is still named', async () => {
    const app = make({ 'app/page.tsx': PAGE, 'app/robots.ts': "export default () => ({ rules: [{ disallow: ['/api/', '/cart'] }, { userAgent: 'BadBot', disallow: '/' }] });" }, site);
    expect(await text(app, '/robots.txt')).toBe('User-agent: *\nDisallow: /api/\nDisallow: /cart\n\nUser-agent: BadBot\nDisallow: /\n\nSitemap: https://acme.test/sitemap.xml');
  });

  it('aiCrawlers keeps out training crawlers, or all of them', async () => {
    const training = await text(make({ 'app/page.tsx': PAGE }, { ...site, aiCrawlers: 'no-training' }), '/robots.txt');
    expect(training).toMatch(/User-agent: GPTBot\n(?:User-agent: .*\n)*Disallow: \/\n/);
    expect(training).toContain('User-agent: Google-Extended');
    expect(training).not.toContain('PerplexityBot');
    expect(await text(make({ 'app/page.tsx': PAGE }, { ...site, aiCrawlers: 'block' }), '/robots.txt')).toContain('User-agent: PerplexityBot');
    expect(await text(make({ 'app/page.tsx': PAGE }, site), '/robots.txt')).not.toContain('GPTBot');
  });

  it('a robots.ts that fails is a 503, so crawlers wait instead of reading everything', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handlerFor(make({ 'app/page.tsx': PAGE, 'app/robots.ts': 'export default () => { throw new Error("db"); };' }, site))(get('/robots.txt'));
    expect([res.status, res.headers['Retry-After']]).toEqual([503, '300']);
  });
});

describe('sitemap', () => {
  it('app/sitemap.ts adds pages and details to the ones found; no made-up priority', async () => {
    const app = make({
      'app/page.tsx': PAGE,
      'app/sitemap.ts': "export default async () => [{ url: '/', lastModified: '2026-05-01', images: ['/a.png'] }, { url: '/item/1', languages: { fr: '/fr/item/1' }, priority: 0.3 }];",
    }, site);
    const xml = await text(app, '/sitemap.xml');
    expect([...xml.matchAll(/<loc>(.*?)</g)].map((m) => m[1])).toEqual(['https://acme.test', 'https://acme.test/item/1']);
    expect(xml).toContain('<lastmod>2026-05-01</lastmod>');
    expect(xml).toContain('<image:image><image:loc>https://acme.test/a.png</image:loc></image:image>');
    expect(xml).toContain('hreflang="fr" href="https://acme.test/fr/item/1"');
    expect(xml.match(/<priority>/g)).toHaveLength(1);
    expect(xml).not.toContain('changefreq');
  });

  it('more than 50,000 pages become an index of files', async () => {
    const app = make({ 'app/page.tsx': PAGE, 'app/sitemap.ts': "export const only = true; export default () => Array.from({ length: 50_001 }, (_, i) => ({ url: '/p/' + i }));" }, site);
    const index = await text(app, '/sitemap.xml');
    expect(index).toContain('<sitemapindex');
    expect([...index.matchAll(/<loc>(.*?)</g)].map((m) => m[1])).toEqual(['https://acme.test/sitemap-1.xml', 'https://acme.test/sitemap-2.xml']);
    expect((await text(app, '/sitemap-2.xml')).match(/<url>/g)).toHaveLength(1);
    expect((await handlerFor(app)(get('/sitemap-3.xml'))).status).toBe(404);
  });

  it('a bad entry names itself in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = make({ 'app/page.tsx': PAGE, 'app/sitemap.ts': "export default () => [{ url: '/a', lastModified: 'soon' }];" }, site);
    expect((await handlerFor(app)(get('/sitemap.xml'))).status).toBe(503);
    expect(String(log.mock.calls[0][1])).toContain('lastModified of /a is not a date: soon');
  });
});

describe('feeds', () => {
  const feed = "export default () => [{ title: 'One', link: '/one', author: 'Ada', description: 'a < b', content: '<p>Hi</p>', pubDate: '2026-01-01', enclosure: { url: '/one.mp3', type: 'audio/mpeg', length: 9 } }];";
  it('production reads the built module, and each format says who wrote what', async () => {
    const app = make({ 'app/page.tsx': PAGE }, { ...site, feed: { language: 'en' } });
    // The source is TypeScript Node cannot run; only the build output can be loaded.
    app.put('.pledge/server/feed.js', feed);
    const rss = await text(app, '/rss.xml');
    expect(rss).toContain('<dc:creator>Ada</dc:creator>');
    expect(rss).not.toContain('<author>');
    expect(rss).toContain('<content:encoded>&lt;p&gt;Hi&lt;/p&gt;</content:encoded>');
    expect(rss).toContain('url="https://acme.test/one.mp3"');
    const atom = await text(app, '/atom.xml');
    expect(atom).toContain('xml:lang="en"');
    expect(atom).toContain('<link rel="enclosure" type="audio/mpeg" length="9" href="https://acme.test/one.mp3"/>');
    expect(JSON.parse(await text(app, '/feed.json')).items[0]).toMatchObject({
      content_html: '<p>Hi</p>', summary: 'a < b', attachments: [{ url: 'https://acme.test/one.mp3', mime_type: 'audio/mpeg', size_in_bytes: 9 }],
    });
  });

  it('a feed that fails is a 503, not an empty feed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = make({ 'app/page.tsx': PAGE, 'app/feed.ts': "export default () => [{ title: 'x', link: '/x', pubDate: 'nope' }];" }, site);
    expect((await handlerFor(app)(get('/rss.xml'))).status).toBe(503);
  });
});

describe('redirects', () => {
  it('old addresses lead to new ones and keep the query', async () => {
    const handler = handlerFor(make({ 'app/page.tsx': PAGE }, { redirects: [{ from: '/blog/:slug', to: '/news/:slug' }, { from: '/s', to: '/?q=1', status: 302 }] }));
    const moved = await handler(get('/blog/a?utm=x'));
    expect([moved.status, moved.headers.Location]).toEqual([308, '/news/a?utm=x']);
    const query = await handler(get('/s?b=2'));
    expect([query.status, query.headers.Location]).toEqual([302, '/?q=1&b=2']);
  });
});

describe('previews stay out of search results', () => {
  it('knows them by the host, PLEDGE_NOINDEX or the config', () => {
    expect(isKeptOutOfSearch({}, { VERCEL_ENV: 'preview' })).toBe(true);
    expect(isKeptOutOfSearch({}, { NETLIFY: 'true', CONTEXT: 'deploy-preview' })).toBe(true);
    expect(isKeptOutOfSearch({}, { PLEDGE_NOINDEX: '1' })).toBe(true);
    expect(isKeptOutOfSearch({}, { VERCEL_ENV: 'production' })).toBe(false);
    expect(isKeptOutOfSearch({ indexable: true }, { PLEDGE_NOINDEX: '1' })).toBe(false);
    expect(isKeptOutOfSearch({ indexable: false }, {})).toBe(true);
  });
  it('pages and files both say so', async () => {
    const running = await serve(make({ 'app/page.tsx': PAGE, 'public/a.txt': 'a' }, { indexable: false }));
    try {
      expect((await running.send('/')).headers['x-robots-tag']).toBe('noindex');
      expect((await running.send('/a.txt')).headers['x-robots-tag']).toBe('noindex');
    } finally {
      await running.close();
    }
  });
});

describe('instrumentation.ts in production', () => {
  it('runs from the build, and /ready waits for it', async () => {
    const g = globalThis as { __registered?: boolean };
    const app = make({ 'app/page.tsx': PAGE });
    app.put('.pledge/server/instrumentation.js', 'export const register = async () => { await new Promise((r) => setTimeout(r, 150)); globalThis.__registered = true; };');
    const running = await serve(app);
    try {
      const early = await running.send('/ready');
      expect([early.status, JSON.parse(early.text).failed]).toEqual([503, ['instrumentation']]);
      await vi.waitFor(async () => expect((await running.send('/ready')).status).toBe(200), 3000);
      expect(g.__registered).toBe(true);
    } finally {
      await running.close();
    }
  });
  it('a register() that fails is reported and keeps the instance out of rotation', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const running = await serve(make({ 'app/page.tsx': PAGE, 'app/instrumentation.ts': 'export const register = () => { throw new Error("no database"); };' }));
    try {
      await vi.waitFor(() => expect(log.mock.calls.flat().some((x) => String(x).includes('no database'))).toBe(true));
      expect((await running.send('/ready')).status).toBe(503);
    } finally {
      await running.close();
    }
  });
});
