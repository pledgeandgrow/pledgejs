import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type { PledgeConfig } from 'pledgestack-shared';
import { createModuleLoader } from './module-loader';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function project(): { root: string; config: PledgeConfig; app: string; out: string } {
  const root = mkdtempSync(join(tmpdir(), 'pledge-ml-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  const app = join(root, 'app');
  const out = join(root, '.pledge', 'server');
  mkdirSync(app, { recursive: true });
  mkdirSync(out, { recursive: true });
  const config = { rootDir: root, appDir: 'app', outDir: '.pledge', publicDir: 'public' } as unknown as PledgeConfig;
  return { root, config, app, out };
}

function put(path: string, content: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return path;
}

describe('createModuleLoader (production)', () => {
  it('resolves direct, .mjs, index and manifest outputs, and caches modules', async () => {
    const { app, out, root, config } = project();
    const direct = put(join(app, 'page.tsx'), '');
    put(join(out, 'page.js'), 'export const id = "direct";');
    const mjs = put(join(app, 'a', 'page.tsx'), '');
    put(join(out, 'a', 'page.mjs'), 'export const id = "mjs";');
    const idx = put(join(app, 'b', 'page.tsx'), '');
    // Strategy 3 looks for <out>/<rel>/<basename>/index.js, i.e. b/page/page/index.js.
    put(join(out, 'b', 'page', 'page', 'index.js'), 'export const id = "index";');
    const viaManifest = put(join(app, 'c', 'layout.tsx'), '');
    put(join(out, 'built', 'c-layout.js'), 'export const id = "manifest";');
    writeFileSync(join(root, '.pledge', '__pledge_ps_manifest.json'), JSON.stringify({
      frontend: [{ file: 'c/layout.tsx' }], api: [], backend: [],
    }));
    // The manifest maps the source to its own path with .js; point it there.
    put(join(out, 'c', 'layout.js'), 'export const id = "manifest";');
    const loader = createModuleLoader(config, false);
    expect(((await loader.load(direct)) as unknown as { id: string }).id).toBe('direct');
    expect(((await loader.load(mjs)) as unknown as { id: string }).id).toBe('mjs');
    expect(((await loader.load(idx)) as unknown as { id: string }).id).toBe('index');
    expect(((await loader.load(viaManifest)) as unknown as { id: string }).id).toBe('manifest');
    expect(await loader.load(direct)).toBe(await loader.load(direct));
    loader.invalidate(direct);
    loader.invalidateAll();
  });

  it('throws a clear error when no build output exists; loadAll records the failure', async () => {
    const { app, config, root } = project();
    const missing = put(join(app, 'm', 'page.tsx'), '');
    writeFileSync(join(root, '.pledge', '__pledge_ps_manifest.json'), '{broken');
    const loader = createModuleLoader(config, false);
    await expect(loader.load(missing)).rejects.toThrow(/Production module not found[\s\S]*pledge build/);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mods = await loader.loadAll([{ filePath: missing } as never]);
    expect(mods.size).toBe(0);
    expect(err).toHaveBeenCalled();
  });

  it('records import errors for loadError and clears them after success', async () => {
    const { app, out, config } = project();
    const bad = put(join(app, 'bad', 'page.tsx'), '');
    const built = put(join(out, 'bad', 'page.js'), 'throw new Error("module init failed");');
    const loader = createModuleLoader(config, false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const mods = await loader.loadAll([{ filePath: bad } as never]);
    expect(mods.size).toBe(0);
    expect(String(loader.loadError!(bad))).toContain('module init failed');
    writeFileSync(built, 'export const ok = 1;');
    loader.invalidateAll();
    expect(loader.loadError!(bad)).toBeUndefined();
  });

  it('uses the adapter for production resolution', async () => {
    const { app, root, config } = project();
    const src = put(join(app, 'x', 'page.tsx'), '');
    const target = put(join(root, 'elsewhere', 'x.js'), 'export const via = "adapter";');
    const adapter = { name: 'custom', resolveProductionPath: vi.fn(() => target), transformFile: vi.fn() };
    const loader = createModuleLoader(config, false, undefined, adapter as never);
    expect(((await loader.load(src)) as unknown as { via: string }).via).toBe('adapter');
    expect(adapter.resolveProductionPath).toHaveBeenCalledWith(src, config);
  });
});

describe('loadMiddleware', () => {
  it('returns null when there is no middleware', async () => {
    const { config } = project();
    expect(await createModuleLoader(config, false).loadMiddleware()).toBeNull();
  });

  it('loads built app middleware in production and caches it', async () => {
    const { app, out, config } = project();
    put(join(app, 'middleware.ts'), 'export default () => {}');
    put(join(out, 'middleware.js'), 'export const marker = "built-mw"; export default function mw() {}');
    const loader = createModuleLoader(config, false);
    const mw = await loader.loadMiddleware();
    expect((mw as unknown as { marker: string }).marker).toBe('built-mw');
    expect(await loader.loadMiddleware()).toBe(mw);
  });

  it('refuses to start when TypeScript middleware has no build output', async () => {
    const { app, config } = project();
    put(join(app, 'middleware.ts'), 'export default () => {}');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(createModuleLoader(config, false).loadMiddleware()).rejects.toThrow(/SECURITY: middleware [\s\S]*has no built output[\s\S]*refusing to start/);
  });

  it('loads root-level plain JS middleware, or its emitted build', async () => {
    const { root, out, config } = project();
    put(join(root, 'middleware.js'), 'export const from = "source";');
    expect(((await createModuleLoader(config, false).loadMiddleware()) as unknown as { from: string }).from).toBe('source');
    put(join(out, 'middleware.js'), 'export const from = "emitted";');
    expect(((await createModuleLoader(config, false).loadMiddleware()) as unknown as { from: string }).from).toBe('emitted');
  });

  it('fails loudly in production when middleware throws on import', async () => {
    const { root, config } = project();
    put(join(root, 'middleware.js'), 'throw new Error("mw broken");');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(createModuleLoader(config, false).loadMiddleware()).rejects.toThrow(/refusing to start without it[\s\S]*mw broken/);
  });
});

describe('createModuleLoader (dev, without the SSR module hook)', () => {
  it('transforms TS through the adapter, imports JS directly, and returns null for broken dev middleware', async () => {
    vi.stubEnv('PLEDGE_DEV_SSR_LOADER', '0');
    const { app, root, config } = project();
    const tsx = put(join(app, 'page.tsx'), 'ignored');
    const compiled = put(join(root, 'compiled', 'page.js'), 'export const t = "transformed";');
    const js = put(join(app, 'plain', 'page.js'), 'export const t = "plain";');
    put(join(app, 'middleware.js'), 'throw new Error("dev mw broken");');
    const adapter = {
      name: 'vite',
      resolveProductionPath: vi.fn(),
      transformFile: vi.fn(async () => ({ fileUrl: pathToFileURL(compiled).href })),
    };
    const loader = createModuleLoader(config, true, 5173, adapter as never);
    expect(((await loader.load(tsx)) as unknown as { t: string }).t).toBe('transformed');
    expect(adapter.transformFile).toHaveBeenCalledWith(tsx, expect.objectContaining({ isDev: true, devServerPort: 5173, rootDir: root }));
    expect(((await loader.load(js)) as unknown as { t: string }).t).toBe('plain');
    await expect(loader.load(join(app, 'nope.tsx'))).rejects.toThrow(/Module not found/);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await loader.loadMiddleware()).toBeNull();
    loader.invalidate(tsx);
  });
});
