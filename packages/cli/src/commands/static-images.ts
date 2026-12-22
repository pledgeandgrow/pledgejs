/**
 * Build-time images for `output: 'export'` (static hosts).
 *
 * `pledgestack/image` points every `srcset` candidate at the server's
 * `/_pledge/image?src=…&w=…&q=…&f=…` endpoint. A static host has no server,
 * so an exported page kept those URLs and every image 404ed. This step runs
 * after the export: it finds those URLs in the written HTML, renders each
 * variant once with sharp into `__pledge__/img/<hash>.<ext>` (which the
 * static-site staging already publishes), and rewrites the pages to point at
 * the files.
 *
 * Without sharp the variants cannot be produced; the URLs are rewritten to
 * the original public file instead (correct but unoptimized) and the build
 * says so once. A `<source type="image/avif">` pointing at a PNG would be
 * wrong, so such a fallback only happens for requests that asked for the
 * source's own format; the others are dropped from the page.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { trySafePath } from 'pledgestack-shared';

/** One `/_pledge/image` request, as `pledgestack/image` emits it. */
export interface ImageRequest {
  src: string;
  width?: number;
  quality?: number;
  format?: OutputFormat;
}

export type OutputFormat = 'avif' | 'webp' | 'jpeg' | 'png';

/** Renders one variant; `null` when it cannot (sharp missing, bad input). */
export type ImageTransform = (
  input: Buffer,
  req: { width?: number; quality?: number; format: OutputFormat },
) => Promise<Buffer | null>;

const SOURCE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif']);
const FORMATS = new Set<OutputFormat>(['avif', 'webp', 'jpeg', 'png']);
const MAX_DIMENSION = 4096;
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
/** Output folder, under the build's `__pledge__/` assets. */
export const STATIC_IMAGE_DIR = 'img';

/** Every `/_pledge/image?…` URL in `html` (attribute-encoded or not). */
export function findImageUrls(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/\/_pledge\/image\?[^"'\s<>,)]+/g)) out.add(m[0]);
  return [...out];
}

function clampInt(raw: string | null, lo: number, hi: number): number | undefined {
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  return Math.min(Math.max(lo, Number(raw)), hi);
}

/** Parses one URL found by {@link findImageUrls}; `null` if unusable. */
export function parseImageUrl(url: string): ImageRequest | null {
  const query = url.slice(url.indexOf('?') + 1).replace(/&amp;/g, '&');
  const params = new URLSearchParams(query);
  const src = params.get('src');
  if (!src) return null;
  const rawFormat = (params.get('f') ?? params.get('format'))?.toLowerCase();
  const format = rawFormat === 'jpg' ? 'jpeg' : rawFormat;
  return {
    src,
    width: clampInt(params.get('w'), 1, MAX_DIMENSION),
    quality: clampInt(params.get('q'), 1, 100),
    format: format && FORMATS.has(format as OutputFormat) ? (format as OutputFormat) : undefined,
  };
}

function sourceFormat(src: string): OutputFormat | null {
  const ext = src.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg';
  return FORMATS.has(ext as OutputFormat) ? (ext as OutputFormat) : null;
}

/** sharp, if the app has it installed (it is optional). */
export async function loadSharpTransform(): Promise<ImageTransform | null> {
  try {
    const mod = 'sharp';
    const sharp = (await import(mod)).default as (input: Buffer, opts?: { limitInputPixels?: number }) => {
      resize: (o: { width?: number; fit: string; withoutEnlargement: boolean }) => ReturnType<typeof sharp>;
      toFormat: (fmt: string, o?: { quality?: number }) => ReturnType<typeof sharp>;
      toBuffer: () => Promise<Buffer>;
    };
    return async (input, req) => {
      try {
        let p = sharp(input, { limitInputPixels: 100_000_000 });
        if (req.width) p = p.resize({ width: req.width, fit: 'inside', withoutEnlargement: true });
        p = p.toFormat(req.format, req.quality ? { quality: req.quality } : undefined);
        return await p.toBuffer();
      } catch {
        return null;
      }
    };
  } catch {
    return null;
  }
}

async function htmlFiles(dir: string, skip: Set<string>, top = true): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (top && skip.has(e.name)) continue;
      out.push(...(await htmlFiles(p, skip, false)));
    } else if (e.isFile() && e.name.endsWith('.html')) {
      out.push(p);
    }
  }
  return out;
}

export interface StaticImageResult {
  /** Variant files written. */
  written: number;
  /** HTML files rewritten. */
  pages: number;
  /** URLs pointed at the unoptimized original (no transform available). */
  fallbacks: number;
  /** URLs whose source is missing or not an image (left untouched). */
  missing: string[];
}

/**
 * Renders the `/_pledge/image` variants referenced by the HTML pages under
 * `outDir` and rewrites the pages to the generated files.
 *
 * `skipDirs` are top-level output folders that are not pages (server
 * bundles, the staged static site, …).
 */
export async function optimizeStaticImages(opts: {
  outDir: string;
  publicDir: string;
  basePath?: string;
  skipDirs?: Set<string>;
  transform?: ImageTransform | null;
}): Promise<StaticImageResult> {
  const base = (opts.basePath ?? '').replace(/\/+$/, '');
  const transform = opts.transform === undefined ? await loadSharpTransform() : opts.transform;
  const result: StaticImageResult = { written: 0, pages: 0, fallbacks: 0, missing: [] };
  const sources = new Map<string, Buffer | null>();
  /** URL → replacement (`null`: drop the candidate). */
  const resolved = new Map<string, string | null>();
  const imgDir = join(opts.outDir, '__pledge__', STATIC_IMAGE_DIR);

  const resolveUrl = async (url: string): Promise<string | null | undefined> => {
    if (resolved.has(url)) return resolved.get(url);
    const req = parseImageUrl(url);
    const srcFormat = req ? sourceFormat(req.src) : null;
    const ext = req?.src.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
    const rel = req?.src.replace(/^\/+/, '') ?? '';
    const hasDot = rel.split(/[\\/]/).some((s) => s.startsWith('.'));
    const path = req && SOURCE_EXTS.has(ext) && !hasDot ? trySafePath(opts.publicDir, rel) : null;
    if (!sources.has(rel) && path) {
      sources.set(rel, await readFile(path).catch(() => null));
    }
    const input = path ? sources.get(rel) ?? null : null;
    if (!req || !input || input.byteLength > MAX_SOURCE_BYTES) {
      if (!result.missing.includes(url)) result.missing.push(url);
      return undefined;
    }
    const format = req.format ?? srcFormat ?? 'webp';
    let out: Buffer | null = null;
    if (transform && ext !== 'gif') out = await transform(input, { width: req.width, quality: req.quality, format });
    let replacement: string | null;
    if (out) {
      const name = `${createHash('sha256').update(input).update(`|${req.width ?? ''}|${req.quality ?? ''}|${format}`).digest('hex').slice(0, 16)}.${format === 'jpeg' ? 'jpg' : format}`;
      await mkdir(imgDir, { recursive: true });
      await writeFile(join(imgDir, name), out);
      result.written++;
      replacement = `${base}/__pledge__/${STATIC_IMAGE_DIR}/${name}`;
    } else if (format === srcFormat || ext === 'gif') {
      // The original is what was asked for, only not resized.
      result.fallbacks++;
      replacement = `${base}/${rel}`;
    } else {
      // An avif/webp candidate cannot be served as the original bytes.
      result.fallbacks++;
      replacement = null;
    }
    resolved.set(url, replacement);
    return replacement;
  };

  for (const file of await htmlFiles(opts.outDir, opts.skipDirs ?? new Set())) {
    const html = await readFile(file, 'utf8');
    const urls = findImageUrls(html);
    if (urls.length === 0) continue;
    const map = new Map<string, string | null>();
    for (const url of urls) {
      const r = await resolveUrl(url);
      if (r !== undefined) map.set(url, r);
    }
    if (map.size === 0) continue;
    const next = rewriteHtml(html, map);
    if (next !== html) {
      await writeFile(file, next);
      result.pages++;
    }
  }
  return result;
}

/** Draws the card served at `pathname`; `null` when it cannot. */
export type CardRenderer = (pathname: string) => Promise<Buffer | null>;

/**
 * Draws the `opengraph-image.tsx` / `twitter-image.tsx` cards the exported
 * pages announce into `__pledge__/img/` and points the tags at the files: a
 * static host cannot draw them, so every shared link would have no image.
 * A tag whose card cannot be drawn is removed.
 */
export async function exportSocialImages(opts: { outDir: string; skipDirs?: Set<string>; render: CardRenderer }): Promise<{ written: number; failed: string[] }> {
  const files = new Map<string, string | null>();
  const tag = /<meta (?:property="og:image"|name="twitter:image") content="([^"]*\/(?:opengraph|twitter)-image)" \/>/g;
  for (const file of await htmlFiles(opts.outDir, opts.skipDirs ?? new Set())) {
    const html = await readFile(file, 'utf8');
    for (const [, address] of html.matchAll(tag)) {
      const url = address.replace(/&amp;/g, '&');
      const { pathname } = new URL(url, 'http://localhost');
      if (files.has(pathname)) continue;
      const png = await opts.render(pathname);
      if (!png) {
        files.set(pathname, null);
        continue;
      }
      const name = `${createHash('sha256').update(png).digest('hex').slice(0, 16)}.png`;
      const dir = join(opts.outDir, '__pledge__', STATIC_IMAGE_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, name), png);
      files.set(pathname, `/__pledge__/${STATIC_IMAGE_DIR}/${name}`);
    }
    const next = html.replace(tag, (whole: string, address: string) => {
      const { pathname, origin } = new URL(address.replace(/&amp;/g, '&'), 'http://localhost');
      const to = files.get(pathname);
      if (!to) return '';
      return whole.replace(address, () => (address.startsWith('/') ? to : origin + to));
    });
    if (next !== html) await writeFile(file, next);
  }
  return {
    written: [...files.values()].filter(Boolean).length,
    failed: [...files].filter(([, to]) => !to).map(([pathname]) => pathname),
  };
}

/**
 * Applies the URL map: replaced URLs in place; a `null` entry removes its
 * `srcset` candidate, and a `<source>` left with no candidates goes too.
 */
export function rewriteHtml(html: string, map: Map<string, string | null>): string {
  // srcset/imagesrcset lists first: candidates are "url descriptor".
  let out = html.replace(/(\b(?:srcset|imagesrcset)=")([^"]*)(")/g, (_m, pre: string, list: string, post: string) => {
    const kept = list
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
      .flatMap((c) => {
        const [u, ...rest] = c.split(/\s+/);
        if (!map.has(u)) return [c];
        const r = map.get(u);
        return r === null || r === undefined ? [] : [[r, ...rest].join(' ')];
      });
    return `${pre}${kept.join(', ')}${post}`;
  });
  out = out.replace(/<source\b[^>]*\bsrcset=""[^>]*>/g, '');
  for (const [u, r] of map) {
    if (r) out = out.split(u).join(r);
  }
  return out;
}
