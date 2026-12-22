import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSources, optimizeUrl } from 'pledgestack-image';
import { exportSocialImages, findImageUrls, parseImageUrl, optimizeStaticImages, rewriteHtml, type ImageTransform } from './static-images';

function site(html: string, files: Record<string, string> = { 'hero.png': 'PNGDATA' }) {
  const root = mkdtempSync(join(tmpdir(), 'pledge-static-img-'));
  const outDir = join(root, '.pledge');
  mkdirSync(join(root, 'public'), { recursive: true });
  mkdirSync(join(outDir, 'blog'), { recursive: true });
  mkdirSync(join(outDir, 'server'), { recursive: true });
  for (const [n, c] of Object.entries(files)) writeFileSync(join(root, 'public', n), c);
  writeFileSync(join(outDir, 'blog', 'index.html'), html);
  writeFileSync(join(outDir, 'server', 'skip.html'), html);
  return { root, outDir, publicDir: join(root, 'public') };
}

/** A fake renderer: the output names the request, so tests can read it. */
const fake: ImageTransform = async (input, req) => Buffer.from(`${input}|${req.width}|${req.quality}|${req.format}`);

describe('static export social images (goal 201)', () => {
  it('draws each card once, keeps the site address, and drops tags it cannot draw', async () => {
    const tag = (url: string, attr = 'property="og:image"') => `<meta ${attr} content="${url}" />`;
    const { root, outDir } = site(
      tag('https://a.test/post/x/opengraph-image') + tag('/post/x/opengraph-image', 'name="twitter:image"') + tag('/broken/twitter-image', 'name="twitter:image"') + tag('/photo.png'),
    );
    try {
      const asked: string[] = [];
      const render = async (p: string) => { asked.push(p); return p.startsWith('/post') ? Buffer.from('CARD') : null; };
      expect(await exportSocialImages({ outDir, skipDirs: new Set(['server', '__pledge__']), render })).toEqual({ written: 1, failed: ['/broken/twitter-image'] });
      expect(asked).toEqual(['/post/x/opengraph-image', '/broken/twitter-image']);
      const [name] = readdirSync(join(outDir, '__pledge__', 'img'));
      expect(readFileSync(join(outDir, 'blog', 'index.html'), 'utf8')).toBe(
        tag(`https://a.test/__pledge__/img/${name}`) + tag(`/__pledge__/img/${name}`, 'name="twitter:image"') + tag('/photo.png'),
      );
      expect(readFileSync(join(outDir, 'server', 'skip.html'), 'utf8')).toContain('opengraph-image');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('static export images', () => {
  it('finds and parses the URLs pledgestack/image emits, attribute-encoded or not', () => {
    const url = optimizeUrl('/img/a b.png', 320, { quality: 80, format: 'avif' });
    const html = `<img src="${url.replace(/&/g, '&amp;')}"><img srcset="${url} 320w">`;
    const found = findImageUrls(html);
    expect(found).toHaveLength(2);
    for (const u of found) {
      expect(parseImageUrl(u)).toEqual({ src: '/img/a b.png', width: 320, quality: 80, format: 'avif' });
    }
    expect(parseImageUrl('/_pledge/image?src=a.png&w=99999&q=0&f=exe')).toEqual({ src: 'a.png', width: 4096, quality: 1, format: undefined });
  });

  it('renders each variant once, writes it under __pledge__/img and rewrites the pages', async () => {
    const sources = generateSources('/hero.png', [320, 640], ['avif', 'jpeg'], 75);
    const srcsets = sources.map((s) => `<source type="${s.type}" srcset="${s.srcSet}">`).join('');
    const { root, outDir, publicDir } = site(`<picture>${srcsets}<img src="${optimizeUrl('/hero.png', 640)}"></picture>`);
    try {
      const r = await optimizeStaticImages({ outDir, publicDir, skipDirs: new Set(['server']), transform: fake });
      expect(r).toMatchObject({ written: 5, pages: 1, fallbacks: 0, missing: [] });
      const page = readFileSync(join(outDir, 'blog', 'index.html'), 'utf8');
      expect(page).not.toContain('/_pledge/image');
      const urls = [...page.matchAll(/\/__pledge__\/img\/([0-9a-f]{16})\.(avif|jpg|webp)/g)];
      expect(new Set(urls.map((m) => m[2]))).toEqual(new Set(['avif', 'jpg', 'webp']));
      const written = readdirSync(join(outDir, '__pledge__', 'img'));
      expect(written).toHaveLength(5);
      expect(readFileSync(join(outDir, '__pledge__', 'img', `${urls.find((m) => m[2] === 'avif')![1]}.avif`), 'utf8')).toMatch(/^PNGDATA\|(320|640)\|75\|avif$/);
      // Skipped folders are not pages.
      expect(readFileSync(join(outDir, 'server', 'skip.html'), 'utf8')).toContain('/_pledge/image');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('without sharp: same-format requests use the original, other formats leave srcset', async () => {
    const avif = optimizeUrl('/hero.png', 320, { format: 'avif' });
    const png = optimizeUrl('/hero.png', 320, { format: 'png' });
    const { root, outDir, publicDir } = site(`<picture><source type="image/avif" srcset="${avif} 320w"><img srcset="${png} 320w" src="/hero.png"></picture>`);
    try {
      const r = await optimizeStaticImages({ outDir, publicDir, skipDirs: new Set(['server']), transform: null });
      expect(r).toMatchObject({ written: 0, fallbacks: 2, pages: 1 });
      const page = readFileSync(join(outDir, 'blog', 'index.html'), 'utf8');
      expect(page).toBe('<picture><img srcset="/hero.png 320w" src="/hero.png"></picture>');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('never reads outside public/ or dotfiles, and reports missing sources', async () => {
    const bad = ['../secret.png', '.env.png', 'nope.png', 'notes.txt'].map((s) => optimizeUrl(s, 10));
    const { root, outDir, publicDir } = site(bad.map((u) => `<img src="${u}">`).join(''), { '.env.png': 'x', 'notes.txt': 'x' });
    writeFileSync(join(root, 'secret.png'), 'outside');
    try {
      const r = await optimizeStaticImages({ outDir, publicDir, transform: fake });
      expect(r.written).toBe(0);
      expect(r.missing).toHaveLength(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rewriteHtml keeps unrelated candidates and descriptors', () => {
    const m = new Map<string, string | null>([['/_pledge/image?src=a.png&w=1', '/x.webp'], ['/_pledge/image?src=a.png&w=2', null]]);
    expect(rewriteHtml('<img srcset="/_pledge/image?src=a.png&w=1 1x, /other.png 2x, /_pledge/image?src=a.png&w=2 3x">', m))
      .toBe('<img srcset="/x.webp 1x, /other.png 2x">');
  });
});
