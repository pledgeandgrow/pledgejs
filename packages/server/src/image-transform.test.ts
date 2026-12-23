import { fork, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { buildSync } from 'esbuild';
import { setImageVersions, type PledgeConfig } from 'pledgestack-shared';
import { createImageHelper } from './image-helper';
import { IMAGE_HELPER_ENV, transformImage } from './image-transform';
import { permissionFlag } from './runtime-security';
import { tryServeOgImage } from './og-image';
import { ogElementToSvg } from './og-response';
import { loadImageVersions, tryServePledgeVirtual, writeImageVersions } from './virtual-modules';

/** The shape of a React element, which is all a card needs. */
const h = (type: unknown, props: Record<string, unknown> = {}, ...children: unknown[]) => ({ type, props: { ...props, children } });

let dir = '';
let png: Buffer;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pledge-image-'));
  png = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#cc0000' } }).png().toBuffer();
  writeFileSync(join(dir, 'a.png'), png);
});
afterAll(() => {
  setImageVersions(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('transformImage', () => {
  it('resizes and converts, never enlarges, and gives null for bytes it cannot read', async () => {
    const small = await sharp((await transformImage(png, { format: 'avif', width: 640 }))!).metadata();
    expect([small.format, small.width, small.height]).toEqual(['heif', 640, 320]);
    expect((await sharp((await transformImage(png, { format: 'webp', width: 4000 }))!).metadata()).width).toBe(800);
    expect(await transformImage(Buffer.from('not an image'), { format: 'png' })).toBeNull();
    expect(await transformImage(png, { format: 'exe' as never })).toBeNull();
    expect(await transformImage(png, { format: 'png', width: 99999 })).toBeNull();
  });
});

describe('image work inside the permission sandbox (goal 204)', () => {
  it('goes to the launcher, and never loads the sharp build that works without native code', async () => {
    // On Linux npm also installs sharp's WebAssembly build. It loads in the
    // sandbox and then blocks the process for good, as this stand-in does.
    mkdirSync(join(dir, 'node_modules', 'sharp'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'sharp', 'index.js'), 'module.exports = () => { for (;;); };');
    // What `pledge start` relaunches: a process without native modules.
    const entry = join(dir, 'app.mjs');
    writeFileSync(join(dir, 'main.ts'), `
      import { readFileSync } from 'node:fs';
      import { transformImage } from ${JSON.stringify(fileURLToPath(new URL('./image-transform.ts', import.meta.url)))};
      const out = await transformImage(readFileSync(process.argv[2]), { format: 'webp', width: 100 });
      const bad = await transformImage(Buffer.from('nope'), { format: 'webp' });
      process.send!({ result: out?.toString('base64') ?? null, bad, addon: (process as any).permission.has('addon') }, () => process.exit(0));
    `);
    buildSync({ entryPoints: [join(dir, 'main.ts')], outfile: entry, bundle: true, platform: 'node', format: 'esm', external: ['sharp'] });
    const helper = createImageHelper(dirname(fileURLToPath(import.meta.url)))!;
    const child = fork(entry, [join(dir, 'a.png')], {
      execArgv: [permissionFlag()!, `--allow-fs-read=*`],
      env: { ...process.env, [IMAGE_HELPER_ENV]: '1' },
    });
    helper.serve(child);
    const got = await new Promise<{ result: string | null; bad: unknown; addon: boolean }>((resolve, reject) => {
      child.on('message', (m: { result?: string | null }) => { if ('result' in m) resolve(m as never); });
      child.on('exit', (code) => reject(new Error(`exit ${code}`)));
    }).finally(() => helper.close());
    expect(got.addon).toBe(false);
    expect(got.bad).toBeNull();
    const meta = await sharp(Buffer.from(got.result!, 'base64')).metadata();
    expect([meta.format, meta.width]).toEqual(['webp', 100]);
  }, 30_000);

  it('the helper process gets no app secrets', async () => {
    process.env.PLEDGE_TEST_SECRET = 'do-not-leak';
    // A stand-in for sharp that writes down its environment.
    const seen = join(dir, 'env.json');
    const mod = join(dir, 'node_modules', 'sharp');
    spawnSync(process.execPath, ['-e', 'require("fs").mkdirSync(process.argv[1],{recursive:true})', mod]);
    writeFileSync(join(mod, 'index.js'), `require('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env)); module.exports = () => { throw new Error('x'); };`);
    const listeners: Array<(m: unknown) => void> = [];
    const replied = new Promise((resolve) => {
      const client = { connected: true, on: (_e: string, fn: (m: unknown) => void) => { listeners.push(fn); }, send: (m: unknown) => { resolve(m); return true; } };
      // Resolve sharp from the temp app first: hide the workspace copy.
      const helper = createImageHelper(dir, [join(dir, 'package.json')])!;
      helper.serve(client as never);
      listeners[0]({ pledge: 'image-job', id: 7, input: png.toString('base64'), format: 'png' });
    });
    expect(await replied).toMatchObject({ id: 7, output: null });
    const env = JSON.parse((await import('node:fs')).readFileSync(seen, 'utf8')) as Record<string, string>;
    delete process.env.PLEDGE_TEST_SECRET;
    expect(JSON.stringify(env)).not.toContain('do-not-leak');
  }, 30_000);
});

describe('opengraph-image.tsx is a real PNG (goal 203)', () => {
  const routes = [{ pattern: '/blog/:slug', opengraphImageFilePath: '/app/og.tsx' }] as never;
  const card = async (mod: unknown) => {
    const res = await tryServeOgImage('/blog/hi/opengraph-image', {} as never, routes, { load: async () => mod } as never);
    expect(res?.headers['Content-Type'] ?? res?.headers['content-type']).toBe('image/png');
    return sharp(Buffer.from(String(res!.body), 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  };
  const pixel = (img: { data: Buffer; info: { width: number; channels: number } }, x: number, y: number) =>
    [...img.data.subarray((y * img.info.width + x) * img.info.channels, (y * img.info.width + x) * img.info.channels + 3)];

  it('draws the layout: background, a coloured box where flexbox puts it, and text', async () => {
    const Box = () => h('div', { style: { width: 200, height: 100, backgroundColor: '#00ff00' } });
    const img = await card({
      default: ({ params }: { params: Record<string, string> }) =>
        h('div', { style: { display: 'flex', flexDirection: 'column', width: 1200, height: 630, backgroundColor: '#101820' } },
          h(Box), h('div', { style: { fontSize: 80, color: '#ffffff' } }, `Post ${params.slug}`)),
    });
    expect([img.info.width, img.info.height]).toEqual([1200, 630]);
    expect(pixel(img, 10, 10)).toEqual([0, 255, 0]);
    expect(pixel(img, 190, 90)).toEqual([0, 255, 0]);
    expect(pixel(img, 1100, 600)).toEqual([0x10, 0x18, 0x20]);
    // Fonts differ per machine, so the text is checked as "light pixels in
    // its line", not against a stored picture.
    let light = 0;
    for (let y = 100; y < 200; y++) for (let x = 0; x < 600; x++) if (pixel(img, x, y)[0] > 200) light++;
    expect(light).toBeGreaterThan(500);
  });

  it('keeps the space between text and a value: Hi {name}', () => {
    const svg = ogElementToSvg({ type: 'div', props: { style: { display: 'flex', width: 600, fontSize: 40 }, children: ['Hi ', 'Ada', ', ', 3] } }, 600, 100);
    expect(svg).toContain('Hi Ada, 3');
  });

  it('honours a size export and hostile text stays text', async () => {
    const img = await card({ size: { width: 400, height: 200 }, default: () => h('div', { style: { width: 400, height: 200, backgroundColor: '#0000ff' } }, '</text><rect width="9999" height="9999" fill="red"/>') });
    expect([img.info.width, img.info.height]).toEqual([400, 200]);
    expect(pixel(img, 390, 190)).toEqual([0, 0, 255]);
  });
});

describe('image addresses follow the file (goal 216)', () => {
  const config = () => ({ rootDir: dir, publicDir: '.', outDir: 'out' }) as PledgeConfig;
  const get = async (url: string, headers: Record<string, string> = {}) => {
    let status = 0; let head: Record<string, string> = {}; let body: Buffer | undefined;
    const res = { writeHead: (s: number, hd: Record<string, string>) => { status = s; head = hd; }, end: (b?: Buffer) => { body = b; } };
    await tryServePledgeVirtual({ url, headers, method: 'GET' } as never, res as never, config(), false);
    return { status, head, body };
  };

  it('only the address with the current hash is kept for a year', async () => {
    const versions = await writeImageVersions(config());
    expect(loadImageVersions(config())).toEqual(versions);
    const v = versions['/a.png'];
    expect(v).toMatch(/^[0-9a-f]{12}$/);
    const base = '/_pledge/image?src=%2Fa.png&w=640&q=75&f=avif';
    const kept = await get(`${base}&v=${v}`);
    expect(kept.head).toMatchObject({ 'Content-Type': 'image/avif', 'Cache-Control': 'public, max-age=31536000, immutable' });
    expect((await sharp(kept.body).metadata()).width).toBe(640);
    for (const url of [base, `${base}&v=000000000000`]) expect((await get(url)).head['Cache-Control']).toBe('public, max-age=0, must-revalidate');
    expect((await get(base, { 'if-none-match': kept.head.ETag })).status).toBe(304);

    writeFileSync(join(dir, 'a.png'), await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00f' } }).png().toBuffer());
    expect((await writeImageVersions(config()))['/a.png']).not.toBe(v);
    expect((await get(base, { 'if-none-match': kept.head.ETag })).status).toBe(200);
  });
});
