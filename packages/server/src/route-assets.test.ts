import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { devRouteAssetsAsRouteAssets, injectRouteAssets, injectRouteAssetsStream, pageAssetsFor, parseDevRouteAssets, parseRouteAssets, type RouteAssets } from './route-assets';
import { loadDevRouteAssets, loadRouteAssets, readClientChunk } from './route-assets-fs';

const SRI = 'sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K/uxy9rx7HNQlGYl1kPzQho1wx4JwY8wC';
const SRI2 = 'sha384-k7Pq9Rs2Tu4Vw6Xy8Za0Bc2De4Fg6Hi8Jk0Lm2No4Pq6Rs8Tu0Vw2Xy4Za6Bc8De';
const assets: RouteAssets = {
  version: 1,
  integrity: { '/__pledge__/client/route-orders.js': SRI, '/__pledge__/client/vendor.js': SRI2 },
  pages: {
    'app/orders/page.tsx': {
      path: '/orders',
      hydration: 'full',
      scripts: [{ url: '/__pledge__/client/route-orders.js', integrity: SRI }],
      preload: [{ url: '/__pledge__/client/vendor.js', integrity: SRI2 }],
      styles: [],
      js: { raw: 10, gzip: 5, brotli: 4 },
    },
    'app/about/page.tsx': { path: '/about', hydration: 'none', scripts: [], preload: [], styles: [], js: { raw: 0, gzip: 0, brotli: 0 } },
  },
};
const html = `<html><head></head><body><div id="__pledge_root__">x</div>
  <script id="__pledge_manifest__" type="application/json">{"pledges":[]}</script>
  <script>window.__PLEDGE_ROUTE__={"params":{},"pattern":"/a\\u003cb"}</script>
  <script type="module" src="/__pledge__/client.js"></script>
</body></html>`;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('route assets (CONTRACT-V3 §5)', () => {
  it('replaces the generic client tag with entry scripts and puts modulepreloads in the head', () => {
    const out = injectRouteAssets(html, assets.pages['app/orders/page.tsx']);
    expect(out).not.toContain('/__pledge__/client.js');
    expect(out).toContain(`<link rel="modulepreload" href="/__pledge__/client/vendor.js" integrity="${SRI2}" crossorigin="anonymous" />`);
    expect(out).toContain(`<script type="module" src="/__pledge__/client/route-orders.js" integrity="${SRI}" crossorigin="anonymous"></script>`);
    expect(out.indexOf('modulepreload')).toBeLessThan(out.indexOf('</head>'));
    expect(out.indexOf('</head>')).toBeLessThan(out.indexOf('route-orders.js"'));
    expect(out).toContain('__PLEDGE_ROUTE__');
  });
  it("drops pledgejs's client.css link when the manifest gives the page its styles", () => {
    const withCss = html.replace('<head></head>', '<head><link rel="stylesheet" href="/__pledge__/client.css" /></head>');
    const page = { ...assets.pages['app/orders/page.tsx'], styles: [{ url: '/__pledge__/client/route-orders.js', integrity: SRI }] };
    expect(injectRouteAssets(withCss, page)).not.toContain('/__pledge__/client.css');
    // Goal 107: a production page's CSS is what it imports (pledgepack's manifest) — never pledgejs's client.css.
    expect(injectRouteAssets(withCss, assets.pages['app/orders/page.tsx'])).not.toContain('/__pledge__/client.css');
    expect(injectRouteAssets(withCss, assets.pages['app/about/page.tsx'])).not.toContain('/__pledge__/client.css');
    // Dev keeps it (pledgejs still serves the dev stylesheet).
    expect(injectRouteAssets(withCss, { ...assets.pages['app/orders/page.tsx'], dev: true })).toContain('/__pledge__/client.css');
  });

  it('stamps the per-request nonce on injected scripts and modulepreloads', () => {
    const out = injectRouteAssets(html, assets.pages['app/orders/page.tsx'], { nonce: 'abc123' });
    expect(out).toContain('<script type="module" nonce="abc123" src="/__pledge__/client/route-orders.js"');
    expect(out).toContain('<link rel="modulepreload" nonce="abc123"');
  });

  it('rewrites streamed HTML even when tags are split across chunks', async () => {
    const enc = new TextEncoder();
    const doc = html.replace('<head></head>', '<head><title>t</title></head>');
    const chunks: string[] = [];
    for (let i = 0; i < doc.length; i += 7) chunks.push(doc.slice(i, i + 7));
    const read = async (page: (typeof assets.pages)[string]) => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ch of chunks) c.enqueue(enc.encode(ch));
          c.close();
        },
      });
      return new Response(injectRouteAssetsStream(stream, page, { nonce: 'n1' })).text();
    };
    const orders = await read(assets.pages['app/orders/page.tsx']);
    expect(orders).toBe(injectRouteAssets(doc, assets.pages['app/orders/page.tsx'], { nonce: 'n1' }));
    const about = await read(assets.pages['app/about/page.tsx']);
    expect(about).not.toMatch(/<script/i);
    expect(about).toContain('<title>t</title>');
  });

  it('a zero-JS page ships no <script> at all (goal 104)', () => {
    const out = injectRouteAssets(html, assets.pages['app/about/page.tsx']);
    expect(out).not.toMatch(/<script/i);
    expect(out).toContain('__pledge_root__');
  });
  it('looks pages up by project-relative file, on Windows and POSIX paths', () => {
    expect(pageAssetsFor(assets, 'C:\\app-root', 'c:\\app-root\\app\\orders\\page.tsx')?.path).toBe('/orders');
    expect(pageAssetsFor(assets, '/srv/x', '/srv/x/app/about/page.tsx')?.path).toBe('/about');
    expect(pageAssetsFor(assets, '/srv/x', '/srv/y/app/about/page.tsx')).toBeNull();
  });
  it('fails closed on tampered tables', () => {
    expect(() => parseRouteAssets({ ...assets, version: 2 })).toThrow();
    const bad = structuredClone(assets);
    bad.pages['app/orders/page.tsx'].scripts[0].url = 'https://evil.example/x.js';
    expect(() => parseRouteAssets(bad)).toThrow(/bad scripts/);
    const mismatch = structuredClone(assets);
    mismatch.pages['app/orders/page.tsx'].scripts[0].integrity = SRI2;
    expect(() => parseRouteAssets(mismatch)).toThrow(/integrity mismatch/);
    const traversal = structuredClone(assets);
    traversal.integrity['/__pledge__/client/../../secret.js'] = SRI;
    expect(() => parseRouteAssets(traversal)).toThrow();
  });
  it('serves only listed chunks, preferring brotli', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-ra-'));
    dirs.push(root);
    mkdirSync(join(root, '.pledge', 'client'), { recursive: true });
    mkdirSync(join(root, '.pledge', '__pledge__'), { recursive: true });
    writeFileSync(join(root, '.pledge', 'client', 'route-orders.js'), 'raw');
    writeFileSync(join(root, '.pledge', 'client', 'route-orders.js.br'), 'br');
    writeFileSync(join(root, '.pledge', 'client', 'other.js'), 'nope');
    writeFileSync(join(root, '.pledge', '__pledge__', 'route-assets.json'), JSON.stringify(assets));
    const config = { rootDir: root, outDir: '.pledge' };
    const loaded = loadRouteAssets(config)!;
    expect(loaded.pages['app/orders/page.tsx'].path).toBe('/orders');
    const br = await readClientChunk(config, loaded, '/__pledge__/client/route-orders.js', 'gzip, br');
    expect(br?.headers['Content-Encoding']).toBe('br');
    expect(br?.body.toString()).toBe('br');
    const raw = await readClientChunk(config, loaded, '/__pledge__/client/route-orders.js', '');
    expect(raw?.body.toString()).toBe('raw');
    expect(await readClientChunk(config, loaded, '/__pledge__/client/other.js')).toBeNull();
    writeFileSync(join(root, '.pledge', '__pledge__', 'route-assets.json'), '{oops');
    expect(() => loadRouteAssets({ rootDir: root, outDir: '.pledge' })).toThrow(/route-assets\.json/);
  });
});

describe('dev route assets (CONTRACT-V3 §6, goal 113)', () => {
  const dev = {
    version: 1 as const,
    fastRefresh: true,
    pages: {
      'app/page.tsx': { path: '/', hydration: 'full' as const, scripts: ['/.pledge/gen/client/runtime.tsx', '/.pledge/gen/client/routes/index.tsx'] },
      'app/about/page.tsx': { path: '/about', hydration: 'none' as const, scripts: [] },
    },
  };

  it('swaps the generic client tag for the page entries, without integrity', () => {
    const table = devRouteAssetsAsRouteAssets(parseDevRouteAssets(dev));
    const html = '<html><head></head><body><div id="__pledge_root__"></div><script type="module" src="/__pledge__/client.js"></script></body></html>';
    const out = injectRouteAssets(html, table.pages['app/page.tsx'], { nonce: 'n1' });
    expect(out).toContain('<script type="module" nonce="n1" src="/.pledge/gen/client/runtime.tsx"></script>');
    expect(out).toContain('src="/.pledge/gen/client/routes/index.tsx"');
    expect(out).not.toContain('/__pledge__/client.js');
    expect(out).not.toContain('integrity');
    // Zero-JS pages ship no framework script in dev either (dev/prod parity).
    expect(injectRouteAssets(html, table.pages['app/about/page.tsx'])).not.toContain('<script');
  });

  it('rejects entries outside the generated dir and malformed tables', () => {
    expect(() => parseDevRouteAssets({ ...dev, pages: { 'app/page.tsx': { path: '/', hydration: 'full', scripts: ['/node_modules/x.js'] } } })).toThrow(/bad scripts/);
    expect(() => parseDevRouteAssets({ ...dev, pages: { 'app/page.tsx': { path: '/', hydration: 'full', scripts: ['/.pledge/gen/client/../../build-policy.json'] } } })).toThrow(/bad scripts/);
    expect(() => parseDevRouteAssets({ version: 2, pages: {} })).toThrow(/malformed/);
    expect(() => parseDevRouteAssets({ ...dev, pages: { 'app/page.tsx': { path: '/', hydration: 'all', scripts: [] } } })).toThrow(/hydration/);
  });

  it('loads .pledge/dev-route-assets.json when present', () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-dev-assets-'));
    try {
      expect(loadDevRouteAssets({ rootDir: root })).toBeNull();
      mkdirSync(join(root, '.pledge'), { recursive: true });
      writeFileSync(join(root, '.pledge', 'dev-route-assets.json'), JSON.stringify(dev));
      expect(loadDevRouteAssets({ rootDir: root })?.pages['app/page.tsx'].scripts).toHaveLength(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
