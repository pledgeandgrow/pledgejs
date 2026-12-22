/**
 * ROADMAP-2 goal 107: SRI and CSP from one source. In a CONTRACT-V3
 * production build every script and style a page loads — on the RSC path
 * too — comes from pledgepack's manifest with the manifest's integrity;
 * pledgejs hashes and serves nothing of its own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { injectRouteAssets, injectRouteAssetsStream, type RouteAssets } from './route-assets';
import { computeAssetIntegrity, fingerprintPledgeAssets, tryServePledgeVirtual } from './virtual-modules';

const sri = (s: string) => `sha384-${createHash('sha384').update(s).digest('base64')}`;
const RUNTIME = 'export const runtime = 1;\n';
const ROUTE = 'import "./runtime.js"; export default 2;\n';
const CSS = 'main{color:red}\n';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function v3Build(rsc = true): { config: PledgeConfig; assets: RouteAssets } {
  const root = mkdtempSync(join(tmpdir(), 'pledge-sri-'));
  dirs.push(root);
  const client = join(root, '.pledge', 'client');
  mkdirSync(client, { recursive: true });
  mkdirSync(join(root, '.pledge', '__pledge__'), { recursive: true });
  writeFileSync(join(client, 'runtime.js'), RUNTIME);
  writeFileSync(join(client, 'route.js'), ROUTE);
  writeFileSync(join(client, 'app.css'), CSS);
  // A stale pledgejs stylesheet from Tailwind must not be served.
  writeFileSync(join(root, '.pledge', '__pledge__', 'client.css'), 'body{}');
  const ref = (url: string, body: string) => ({ url, integrity: sri(body) });
  const assets: RouteAssets = {
    version: 1,
    integrity: { '/__pledge__/client/runtime.js': sri(RUNTIME), '/__pledge__/client/route.js': sri(ROUTE), '/__pledge__/client/app.css': sri(CSS) },
    pages: {
      'app/page.tsx': {
        path: '/', hydration: 'full',
        scripts: [ref('/__pledge__/client/route.js', ROUTE)],
        preload: [ref('/__pledge__/client/runtime.js', RUNTIME)],
        styles: [ref('/__pledge__/client/app.css', CSS)],
        js: { raw: 1, gzip: 1, brotli: 1 },
      },
    },
  };
  writeFileSync(join(root, '.pledge', '__pledge__', 'route-assets.json'), JSON.stringify(assets));
  const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc, tailwind: true, output: 'standalone', framework: 'react' } as unknown as PledgeConfig;
  return { config, assets };
}

function fakeRes() {
  const res = { status: 0, headers: {} as Record<string, string>, body: '' };
  return {
    res,
    sink: {
      writeHead(status: number, headers?: Record<string, string>) { res.status = status; res.headers = headers ?? {}; return this; },
      end(body?: string | Buffer) { res.body = body === undefined ? '' : String(body); return this; },
    },
  };
}

/** The RSC path's HTML (renderer-react `renderRSC`): only the rsc-client tag, plus pledgejs's stylesheet. */
const RSC_HTML = `<!DOCTYPE html><html><head><link rel="stylesheet" href="/__pledge__/client.css" /></head><body>
  <div id="__pledge_root__">hi</div>
  <script id="__pledge_manifest__" type="application/json">{}</script>
  <script type="module" integrity="sha384-local" src="/__pledge__/rsc-client.js"></script>
</body></html>`;
/** core's streamed RSC shell: client.js and rsc-client.js. */
const RSC_STREAM_HTML = `<!DOCTYPE html><html><head><link rel="stylesheet" href="/__pledge__/client.css" /></head><body><div id="__pledge_root__">hi</div>
  <script type="module" src="/__pledge__/client.js"></script>
  <script type="module" src="/__pledge__/rsc-client.js"></script>
</body></html>`;

function tagsOf(html: string): Array<{ url: string; integrity: string | null }> {
  return [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"[^>]*>/g)].map((m) => ({ url: m[1], integrity: /\bintegrity="([^"]+)"/.exec(m[0])?.[1] ?? null }));
}

describe('goal 107: SRI and CSP from one source', () => {
  it('computeAssetIntegrity takes every hash from the manifest (no rsc-client.js / client.css hashing)', async () => {
    const { config, assets } = v3Build();
    const integrity = await computeAssetIntegrity(config, false);
    expect(integrity).toEqual(assets.integrity);
    expect(Object.keys(integrity).some((u) => /rsc-client|__pledge__\/client\.(js|css)/.test(u))).toBe(false);
  });

  it('RSC pages load only manifest files, each with the manifest integrity (buffered and streamed)', async () => {
    const { assets } = v3Build();
    const page = assets.pages['app/page.tsx'];
    const buffered = injectRouteAssets(RSC_HTML, page, { nonce: 'n1' });
    const stream = injectRouteAssetsStream(new Response(RSC_STREAM_HTML).body!, page, { nonce: 'n1' });
    const streamed = await new Response(stream).text();
    for (const out of [buffered, streamed]) {
      expect(out).not.toContain('rsc-client');
      expect(out).not.toContain('/__pledge__/client.css');
      expect(out).not.toContain('/__pledge__/client.js');
      const tags = tagsOf(out);
      expect(tags.map((t) => t.url).sort()).toEqual(['/__pledge__/client/app.css', '/__pledge__/client/route.js', '/__pledge__/client/runtime.js']);
      for (const t of tags) expect(t.integrity).toBe(assets.integrity[t.url]);
      expect(out.match(/src="\/__pledge__\/client\/route\.js"/g)).toHaveLength(1);
    }
  });

  it('pledgejs\'s own client.js, rsc-client.js and client.css are not served; manifest chunks are, byte-for-byte', async () => {
    const { config, assets } = v3Build();
    for (const url of ['/__pledge__/client.js', '/__pledge__/rsc-client.js', '/__pledge__/client.css', '/__pledge__/rsc-client.0123456789abcdef.js', '/__pledge__/client.0123456789abcdef.css']) {
      const { res, sink } = fakeRes();
      expect(await tryServePledgeVirtual({ url, headers: {} } as never, sink as never, config, false)).toBe(true);
      expect(res.status, url).toBe(404);
    }
    for (const [url, expected] of Object.entries(assets.integrity)) {
      const { res, sink } = fakeRes();
      await tryServePledgeVirtual({ url, headers: {}, method: 'GET' } as never, sink as never, config, false);
      expect(res.status).toBe(200);
      expect(sri(res.body)).toBe(expected);
    }
    // A file in client/ that the manifest does not list is not served.
    writeFileSync(join(config.rootDir, '.pledge', 'client', 'extra.js'), 'alert(1)');
    const { res, sink } = fakeRes();
    await tryServePledgeVirtual({ url: '/__pledge__/client/extra.js', headers: {} } as never, sink as never, config, false);
    expect(res.status).toBe(404);
  });

  it('the build does not fingerprint pledgejs assets for a V3 build', async () => {
    const { config } = v3Build();
    writeFileSync(join(config.rootDir, '.pledge', '__pledge__', 'asset-manifest.json'), '{"version":1,"urls":{}}');
    const manifest = await fingerprintPledgeAssets(config);
    expect(manifest.urls).toEqual({});
    expect(existsSync(join(config.rootDir, '.pledge', '__pledge__', 'asset-manifest.json'))).toBe(false);
  });

  it('dev still serves and hashes the generated modules', async () => {
    const { config } = v3Build();
    writeFileSync(join(config.rootDir, '.pledge', '__pledge__', 'client.css'), 'body { margin: 0 }');
    const integrity = await computeAssetIntegrity(config, true);
    // It changes while pages are open: a pinned hash would block it.
    expect(integrity['/__pledge__/client.css']).toBeUndefined();
    expect(integrity['/__pledge__/rsc-client.js']).toMatch(/^sha384-/);
  });
});
