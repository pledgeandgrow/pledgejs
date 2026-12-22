import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { sitemapPlugin } from './index';

/** Goals 208–210: the sitemap file of a build lists what the build wrote. */
let root = '';
const put = (file: string, body = '') => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), body);
};
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    stdio: 'ignore',
    env: { ...process.env, GIT_COMMITTER_DATE: '2024-03-01T12:00:00Z', GIT_AUTHOR_DATE: '2024-03-01T12:00:00Z' },
  });
const entries = async (output: string) => {
  await sitemapPlugin({ siteUrl: 'https://a.test' }).buildEnd!({ rootDir: root, appDir: 'app', outDir: '.pledge', output } as PledgeConfig);
  const xml = readFileSync(join(root, '.pledge/sitemap.xml'), 'utf8');
  return Object.fromEntries([...xml.matchAll(/<loc>(.*?)<\/loc>(?:\s*<lastmod>(.*?)<\/lastmod>)?/g)].map((m) => [m[1], m[2]]));
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pledge-sitemap-'));
  for (const page of ['', 'hidden/', 'about/', 'blog/[slug]/']) put(`app/${page}page.tsx`, 'export default () => null;');
  put('.pledge/index.html', '<title>Home</title>');
  put('.pledge/hidden.html', '<meta name="robots" content="noindex, nofollow" />');
  put('.pledge/blog/one.html', '<title>One</title>');
  put('.pledge/blog/draft.html', '<meta content="noindex" name="robots">');
  put('.pledge/server/secret.html');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('sitemap plugin', () => {
  it('lists generated pages and leaves out noindex ones', async () => {
    expect(Object.keys(await entries('standalone')).sort()).toEqual(['https://a.test', 'https://a.test/about', 'https://a.test/blog/one']);
    // A static host has only the files that were written.
    expect(Object.keys(await entries('export')).sort()).toEqual(['https://a.test', 'https://a.test/blog/one']);
  });

  it('dates come from git, or are left out', async () => {
    expect(new Set(Object.values(await entries('export')))).toEqual(new Set([undefined]));
    git('init', '-q');
    git('add', 'app/page.tsx');
    git('commit', '-qm', 'home');
    expect(await entries('export')).toEqual({ 'https://a.test': '2024-03-01', 'https://a.test/blog/one': undefined });
  });
});
