import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { readPage, runSeoCheck } from './seo';

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); server = undefined; }));

type Page = string | { status: number; headers?: Record<string, string>; body?: string };
async function site(pages: Record<string, Page>): Promise<URL> {
  server = createServer((req, res) => {
    const page = pages[req.url ?? ''] ?? { status: 404 };
    const { status, headers, body } = typeof page === 'string' ? { status: 200, headers: undefined, body: page } : page;
    res.writeHead(status, { 'content-type': req.url?.endsWith('.xml') ? 'application/xml' : 'text/html', connection: 'close', ...headers });
    res.end(body);
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
}
const page = (title: string, body = '', head = '') => `<!DOCTYPE html><html lang="en"><head><title>${title}</title><meta name="description" content="About ${title}">${head}</head><body><h1>${title}</h1>${body}</body></html>`;
const sitemap = (...paths: string[]) => `<urlset>${paths.map((p) => `<url><loc>https://acme.test${p}</loc></url>`).join('')}</urlset>`;

describe('pledge seo', () => {
  it('a sound site has no findings', async () => {
    const target = await site({
      '/': page('Home', '<a href="/about">About</a><a href="/login">Log in</a><a href="https://other.test/x">x</a><a href="mailto:a@b.c">m</a><img src="/a.png" alt="">'),
      '/about': page('About', '<a href="/">Home</a>', '<link rel="canonical" href="https://acme.test/about">'),
      '/login': { status: 401 },
      '/sitemap.xml': sitemap('/', '/about'),
    });
    expect(await runSeoCheck(target)).toMatchObject({ pages: 2, truncated: false, findings: [] });
  });

  it('names every problem, with where it comes from', async () => {
    const target = await site({
      '/': page('Home', '<a href="/gone">x</a><a href="/old">y</a><a href="/twin">t</a><a href="/bare">b</a><img src="/a.png"><script type="application/ld+json">{"@type":"Product","name":"L"}</script>'),
      '/old': { status: 301, headers: { location: '/twin' } },
      '/twin': page('Home', '', '<link rel="canonical" href="/">'),
      '/bare': '<html><body>hi</body></html>',
      '/lost': page('Lost'),
      '/secret': page('Secret', '', '<meta name="robots" content="noindex">'),
      '/sitemap.xml': sitemap('/', '/lost', '/secret'),
    });
    const lines = (await runSeoCheck(target)).findings.map((f) => `${f.level} ${f.check} ${f.path} ${f.message}`);
    for (const expected of [
      'error links /gone answers 404 (linked from /)',
      'warning links /old redirects to /twin: link there directly (linked from /)',
      'warning canonical /twin names / as the original, so this page will not be listed',
      'error title /bare has no title',
      'warning description /bare has no description',
      'warning heading /bare has no h1',
      'warning language /bare does not say its language (<html lang>)',
      'error images / image /a.png has no alt text (alt="" for decoration)',
      'warning structured-data / Product: "offers" or "review" or "aggregateRating" is missing',
      'warning orphan /lost is in the sitemap, but no page links to it',
      'error sitemap /secret is in the sitemap, but asks not to be listed (noindex)',
    ]) expect(lines).toContain(expected);
    expect(lines).toHaveLength(11);
  });

  it('two pages with the same title are reported once', async () => {
    const target = await site({ '/': page('Same', '<a href="/b">b</a>'), '/b': page('Same'), '/sitemap.xml': sitemap('/') });
    expect((await runSeoCheck(target)).findings.map((f) => f.message)).toEqual(['has the same title as /: "Same"', 'has the same description as /: "About Same"']);
  });

  it('stops at the page limit and says so', async () => {
    const target = await site(new Proxy({}, { get: (_, path) => (String(path) === '/sitemap.xml' ? { status: 404 } : page(String(path), `<a href="${String(path)}x">next</a>`)) }) as Record<string, Page>);
    expect(await runSeoCheck(target, 20)).toMatchObject({ pages: 20, truncated: true });
  });

  it('does not count markup inside comments and scripts', () => {
    expect(readPage('<html lang=en><!-- <h1>x</h1> --><script>"<h1>"</script><h1>a</h1><img src=x alt></html>')).toMatchObject({ h1: 1, lang: 'en', imagesWithoutAlt: [] });
  });
});
