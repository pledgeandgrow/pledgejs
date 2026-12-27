import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { copyPublicDir, stageStaticSite } from './build';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function files(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(root, p).replace(/\\/g, '/'));
    }
  };
  walk(root);
  return out.sort();
}

describe('copyPublicDir (goal 215)', () => {
  it('leaves out the starter security contact until it is changed', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-public-'));
    const contact = join(dir, 'public', '.well-known', 'security.txt');
    mkdirSync(join(contact, '..'), { recursive: true });
    const config = { rootDir: dir, publicDir: 'public', appDir: 'app', outDir: '.pledge' } as PledgeConfig;
    writeFileSync(contact, 'Contact: mailto:security@example.com\n');
    await copyPublicDir(config);
    expect(files(dir)).toEqual(['public/.well-known/security.txt']);
    writeFileSync(contact, 'Contact: mailto:security@acme.test\n');
    await copyPublicDir(config);
    expect(files(dir)).toContain('.pledge/public/.well-known/security.txt');
  });
});

/** 2026-12-17 audit: static deploys shipped only public/ (no pages). */
describe('stageStaticSite', () => {
  it('stages pages, client assets and public files, and nothing from the server side', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-static-'));
    const w = (rel: string, body = 'x') => {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), body);
    };
    w('index.html');
    w('blog/post.html');
    w('__pledge__/client.ab12cd34.js');
    w('__pledge__/client.ab12cd34.js.map');
    w('__pledge__/build-integrity.json');
    w('public/logo.png');
    w('public/.well-known/security.txt');
    w('server/page.mjs');
    w('client/chunk.js');
    w('report/index.html');
    w('bom.cdx.json');
    w('__pledge_ps_manifest.json');
    w('static/stale.html');

    const n = await stageStaticSite(dir);
    const staged = files(join(dir, 'static'));
    expect(staged).toEqual([
      '.well-known/security.txt',
      '__pledge__/client.ab12cd34.js',
      '__pledge__/client/chunk.js',
      'blog/post.html',
      'index.html',
      'logo.png',
    ]);
    expect(n).toBe(staged.length);
  });

  it('ships root-level sitemap.xml and robots.txt written by plugins; public/ wins on a clash (PJK-25)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pledge-static-'));
    const w = (rel: string, body = 'x') => {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), body);
    };
    w('index.html');
    w('sitemap.xml', '<urlset/>');
    w('robots.txt', 'from-plugin');
    w('public/robots.txt', 'from-public');
    w('bom.cdx.json');
    await stageStaticSite(dir);
    expect(files(join(dir, 'static'))).toEqual(['index.html', 'robots.txt', 'sitemap.xml']);
    expect(readFileSync(join(dir, 'static', 'robots.txt'), 'utf8')).toBe('from-public');
  });
});
