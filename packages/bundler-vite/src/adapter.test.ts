import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PledgeConfig } from 'pledgestack-shared';
import { viteAdapter } from './index';

const SOURCE = 'const answer: number = 42;\nexport default function Page() { return answer; }\n';

describe('vite adapter', () => {
  let dir: string;
  let prevCwd: string;

  beforeAll(async () => {
    prevCwd = process.cwd();
    dir = await mkdtemp(join(tmpdir(), 'pledge-bundler-'));
    await mkdir(join(dir, 'app'), { recursive: true });
    await writeFile(join(dir, 'app', 'page.ts'), SOURCE);
    await writeFile(join(dir, 'app', 'style.css'), 'body{color:red}');
    await writeFile(join(dir, 'secret.txt'), 'top secret');
    process.chdir(dir);
  });

  afterAll(async () => {
    process.chdir(prevCwd);
    // Best-effort cleanup: Windows can briefly hold directory handles after chdir.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('identifies itself', () => {
    expect(viteAdapter.name).toBe('vite');
    expect(typeof viteAdapter.build).toBe('function');
    expect(typeof viteAdapter.startDevServer).toBe('function');
    expect(typeof viteAdapter.transformFile).toBe('function');
  });

  it('transformFile compiles TypeScript to JavaScript with an inline sourcemap', async () => {
    const { fileUrl } = await viteAdapter.transformFile(join(dir, 'app', 'page.ts'), { isDev: false });
    const out = await readFile(fileURLToPath(fileUrl), 'utf-8');
    expect(out).not.toContain(': number');
    expect(out).toMatch(/Page as default/);
    expect(out).toContain('sourceMappingURL=data:application/json');
  });

  it('caches production transforms', async () => {
    const file = join(dir, 'app', 'page.ts');
    await viteAdapter.transformFile(file, { isDev: false });
    const again = await viteAdapter.transformFile(file, { isDev: false });
    expect(again.cached).toBe(true);
  });

  it('passes non-script files through untouched', async () => {
    const css = join(dir, 'app', 'style.css');
    const { fileUrl } = await viteAdapter.transformFile(css, { isDev: false });
    expect(fileURLToPath(fileUrl)).toBe(css);
  });

  it('resolveProductionPath falls back to the source when nothing was built', () => {
    const config = { rootDir: dir, appDir: 'app', outDir: '.pledge' } as PledgeConfig;
    const src = join(dir, 'app', 'page.ts');
    expect(viteAdapter.resolveProductionPath?.(src, config)).toBe(src);
  });

  it('builds real server and client bundles from the route files (not the app directory)', async () => {
    const proj = await mkdtemp(join(tmpdir(), 'pledge-vite-build-'));
    try {
      await mkdir(join(proj, 'app', 'users'), { recursive: true });
      await writeFile(join(proj, 'app', 'page.ts'), SOURCE);
      await writeFile(join(proj, 'app', 'users', 'page.ts'), SOURCE);
      // Not routes: must not become build entries (a test file would drag
      // in vitest; a helper is pulled into the route bundle via imports).
      await writeFile(join(proj, 'app', 'page.test.ts'), "import 'vitest';\n");
      await writeFile(join(proj, 'app', 'types.d.ts'), 'export {};\n');
      await writeFile(join(proj, 'app', 'helper.ts'), 'export const helper = 1;\n');
      const config = { rootDir: proj, appDir: 'app', outDir: '.pledge', output: 'server' } as PledgeConfig;
      const result = await viteAdapter.build(config);
      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
      // resolveProductionPath looks for <outDir>/server/<route>.js
      expect(existsSync(join(proj, '.pledge', 'server', 'page.js'))).toBe(true);
      expect(existsSync(join(proj, '.pledge', 'server', 'users', 'page.js'))).toBe(true);
      // Non-convention files are not entries — helpers reach the bundle via
      // the import graph, not their own server/*.js output.
      expect(existsSync(join(proj, '.pledge', 'server', 'helper.js'))).toBe(false);
      expect(viteAdapter.resolveProductionPath?.(join(proj, 'app', 'users', 'page.ts'), config)).toBe(
        join(proj, '.pledge', 'server', 'users', 'page.js'),
      );
      expect(existsSync(join(proj, '.pledge', 'client', 'assets'))).toBe(true);
    } finally {
      await rm(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  }, 60000);

  it('builds page.mdx and the middleware that middlewarePath names, for the server only', async () => {
    const proj = await mkdtemp(join(tmpdir(), 'pledge-vite-mdx-'));
    try {
      const files = {
        'app/page.ts': SOURCE, 'app/guide/page.mdx': '---\ntitle: Guide\n---\n# Read me\n', 'server/guard.ts': 'export default (): { next: boolean } => ({ next: true });\n', 'app/middleware.ts': "throw new Error('not this one');\n",
        'node_modules/react/package.json': '{"name":"react","version":"19.0.0","main":"index.js"}', 'node_modules/react/index.js': 'exports.createElement = (...a) => a;\n',
      };
      for (const [file, body] of Object.entries(files)) { await mkdir(join(proj, file, '..'), { recursive: true }); await writeFile(join(proj, file), body); }
      const result = await viteAdapter.build({ rootDir: proj, appDir: 'app', outDir: '.pledge', output: 'standalone', middlewarePath: 'server/guard.ts' } as PledgeConfig);
      expect(result.error).toBeUndefined();
      expect(readFileSync(join(proj, '.pledge/server/guide/page.js'), 'utf-8')).toContain('<h1>Read me</h1>');
      const middleware = readFileSync(join(proj, '.pledge/server/middleware.js'), 'utf-8');
      expect([middleware.includes('next'), middleware.includes('not this one')]).toEqual([true, false]);
      const client = readdirSync(join(proj, '.pledge/client'), { recursive: true, encoding: 'utf-8' }).join();
      expect(client).not.toMatch(/guide|guard|middleware/);
    } finally {
      await rm(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  }, 60000);

  it('client bundles cannot import server-only modules silently — the marker survives bundling and throws on eval', async () => {
    // SECURITY-100 B-16: the server-only contract is enforced at eval time —
    // a client chunk that reaches the marker must throw, not silently drop it.
    const proj = await mkdtemp(join(tmpdir(), 'pledge-server-only-'));
    try {
      await mkdir(join(proj, 'app'), { recursive: true });
      // A client entry (page.ts is a client convention) importing the marker.
      await writeFile(
        join(proj, 'app', 'server-only.ts'),
        `throw new Error("This module cannot be imported from a Client Component module.");\n`,
      );
      await writeFile(
        join(proj, 'app', 'page.ts'),
        `import './server-only';\nexport default function Page() { return null; }\n`,
      );
      const config = { rootDir: proj, appDir: 'app', outDir: '.pledge', output: 'server' } as PledgeConfig;
      const result = await viteAdapter.build(config);
      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);

      // Find the emitted client entry chunk and evaluate it — importing it
      // must run the marker's throw, proving the boundary survived bundling.
      const { readdir } = await import('node:fs/promises');
      const { pathToFileURL } = await import('node:url');
      const assets = join(proj, '.pledge', 'client', 'assets');
      const pageChunk = (await readdir(assets)).find((f) => f.startsWith('page.') && f.endsWith('.js'));
      expect(pageChunk).toBeDefined();
      await expect(import(pathToFileURL(join(assets, pageChunk!)).href)).rejects.toThrow(
        /Client Component module/,
      );
    } finally {
      await rm(proj, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  }, 60000);

  describe('dev server / HMR (vite mocked)', () => {
    it('starts the Vite dev server with HMR on and wires reload to the websocket', async () => {
      const sent: unknown[] = [];
      const invalidated: unknown[] = [];
      const listen = vi.fn(async () => {});
      const close = vi.fn(async () => {});
      const createServer = vi.fn(async () => ({
        listen,
        close,
        ws: { send: (m: unknown) => sent.push(m) },
        moduleGraph: {
          getModuleById: (id: string) => (id === '/known.ts' ? { id } : undefined),
          invalidateModule: (m: unknown) => invalidated.push(m),
        },
      }));
      vi.doMock('vite', () => ({ createServer }));
      vi.resetModules();
      const { viteAdapter } = await import('./index');

      const config = { rootDir: dir, appDir: 'app', outDir: '.pledge-out' } as PledgeConfig;
      const handle = await viteAdapter.startDevServer(config, { port: 3000, bundlerPort: 4321, hostname: '127.0.0.1' });

      expect(listen).toHaveBeenCalled();
      const opts = createServer.mock.calls[0][0] as { server: { hmr: boolean; port: number } };
      expect(opts.server.hmr).toBe(true);
      expect(opts.server.port).toBe(4321);

      // reload() of a known module invalidates it and triggers a browser reload.
      handle.reload?.('/known.ts');
      expect(invalidated).toHaveLength(1);
      expect(sent).toEqual([{ type: 'full-reload' }]);
      // reload() of an unknown module is a no-op (nothing to invalidate).
      handle.reload?.('/unknown.ts');
      expect(sent).toHaveLength(1);
      handle.reloadAll?.();
      expect(sent).toHaveLength(2);

      await handle.stop();
      expect(close).toHaveBeenCalled();
      vi.doUnmock('vite');
    });

    it('build reports failure (not a throw) when the Vite build rejects', async () => {
      vi.doMock('vite', () => ({ build: async () => { throw new Error('boom'); } }));
      vi.resetModules();
      const { viteAdapter } = await import('./index');
      const config = { rootDir: dir, appDir: 'app', outDir: '.pledge-out' } as PledgeConfig;
      const result = await viteAdapter.build(config);
      expect(result.success).toBe(false);
      expect(result.error).toContain('boom');
      vi.doUnmock('vite');
    });
  });

});
