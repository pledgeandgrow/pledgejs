import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig, type PledgeConfig, type UserConfig } from 'pledgestack-shared';
import { findClearnetLoads, isClearnetUrl, onionCommand, scanForClearnet } from './onion';

const ONION = `http://${'q'.repeat(56)}.onion`;
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const urls = (text: string, kind: 'html' | 'css' | 'js', file = '') => findClearnetLoads(text, kind, file).map((l) => `${l.kind} ${l.url}`);

describe('clearnet loads', () => {
  it('tells clearnet URLs from onion and relative ones', () => {
    expect(isClearnetUrl('https://fonts.example/a.woff2')).toBe(true);
    expect(isClearnetUrl('//cdn.example/x.js')).toBe(true);
    expect(isClearnetUrl(`${ONION}/x.js`)).toBe(false);
    expect(isClearnetUrl('/x.js')).toBe(false);
    expect(isClearnetUrl('data:image/png;base64,xx')).toBe(false);
  });

  it('finds what a page would fetch, not the links a visitor may follow', () => {
    const html = `<html><head>
<link rel="stylesheet" href="https://cdn.example/site.css">
<link rel="canonical" href="https://shop.example/">
<link rel="icon" href="${ONION}/favicon.ico">
<script src="https://analytics.example/a.js"></script>
<meta http-equiv="refresh" content="5; url=https://shop.example/">
</head><body>
<img srcset="/small.png 1x, https://img.example/big.png 2x">
<a href="https://shop.example/about">About</a>
<form action="https://forms.example/submit" method="post"></form>
<svg><image href="https://img.example/logo.svg"/></svg>
<style>@font-face { src: url('https://fonts.example/a.woff2') } @import "https://cdn.example/b.css";</style>
</body></html>`;
    expect(urls(html, 'html')).toEqual([
      '<link href> https://cdn.example/site.css',
      'src https://analytics.example/a.js',
      'srcset https://img.example/big.png',
      'form submits to https://forms.example/submit',
      '<image href> https://img.example/logo.svg',
      'meta refresh https://shop.example/',
      'css url() https://fonts.example/a.woff2',
      '@import https://cdn.example/b.css',
    ]);
  });

  it('reads JSX and script loads, but not URLs that are only data in code', () => {
    const tsx = `export default function Page() {
  const docs = "https://docs.example/";
  const action = "https://not-a-form.example";
  fetch("https://api.example/data");
  return <><img src="https://img.example/a.png" /><a href={docs}>Docs</a></>;
}
import("https://esm.example/x.js");`;
    expect(urls(tsx, 'js')).toEqual(['src https://img.example/a.png', 'script load https://api.example/data', 'script load https://esm.example/x.js']);
    expect(urls('![logo](https://img.example/logo.png) and [a link](https://example.com)', 'html', 'post.md')).toEqual(['markdown image https://img.example/logo.png']);
  });
});

function app(files: Record<string, string>, onion: UserConfig['onion'] = { address: ONION }): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-onion-scan-'));
  dirs.push(root);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  return { ...resolveConfig({ onion } as UserConfig), rootDir: root } as PledgeConfig;
}

describe('pledge onion check', () => {
  it('scans the app and what the build sends to browsers, not the server bundles', async () => {
    const config = app({
      'app/page.tsx': 'export default () => <link rel="stylesheet" href="https://fonts.example/css" />;\n',
      'public/embed.html': '<iframe src="https://video.example/v/1"></iframe>',
      '.pledge/client/route.js': 'fetch("https://telemetry.example/e")',
      '.pledge/server/route.js': 'fetch("https://api.payments.example/charge")',
      'app/clean.tsx': 'export default () => <img src="/logo.png" />;\n',
    });
    expect(scanForClearnet(config).map((l) => `${l.file}:${l.line} ${l.url}`).sort()).toEqual([
      '.pledge/client/route.js:1 https://telemetry.example/e',
      'app/page.tsx:1 https://fonts.example/css',
      'public/embed.html:1 https://video.example/v/1',
    ]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await onionCommand('check', config)).toBe(1);
    expect(await onionCommand('check', app({ 'app/page.tsx': 'export default () => <p>hi</p>;' }))).toBe(0);
  });

  it('prints the torrc, and needs an onion service configured', async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => (out.push(String(s)), true));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await onionCommand('torrc', app({}, { address: ONION, listen: 4321 }))).toBe(0);
    expect(out.join('')).toContain('HiddenServicePort 80 127.0.0.1:4321');
    expect(await onionCommand('torrc', { ...app({}), onion: undefined })).toBe(1);
  });
});
