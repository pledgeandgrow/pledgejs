/**
 * ROADMAP-2 goal 109: dev SSR modules are transformed by pledgepack's
 * `/__pledge_ssr/<path>` endpoint, not esbuild. A stand-in server plays
 * pledgepack here; the real endpoint is covered in pledgepack
 * (`crates/dev-server/tests/e2e.rs` `ssr_endpoint_transforms_project_files_for_node`).
 * The hooks run in a child Node process, as `pledge dev` runs them.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { DEV_SSR_HOOKS_SOURCE } from './dev-ssr-loader';
import { devWarmupModulePath, prewarmDevSsr } from './dev-prewarm';

const root = mkdtempSync(join(tmpdir(), 'pledge-ssr-pp-'));
const requests: { url: string; token: string | undefined }[] = [];
let server: Server | undefined;

afterAll(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  rmSync(root, { recursive: true, force: true });
});

describe('dev SSR through pledgepack (goal 109)', () => {
  it('fetches every project module from /__pledge_ssr/ with the dev token, no esbuild', async () => {
    server = createServer((req, res) => {
      res.setHeader('content-type', 'text/javascript; charset=utf-8');
      requests.push({ url: req.url!, token: req.headers['x-pledge-token'] as string | undefined });
      if (req.url!.startsWith('/__pledge_ssr/app/page.tsx')) return void res.end("import { n } from './lib';\nexport const out = 'pledgepack:' + n;\n");
      if (req.url!.startsWith('/__pledge_ssr/app/lib.ts')) return void res.end('export const n = 2;\n');
      if (req.url!.startsWith('/__pledge_ssr/app/view.sprout.tsx')) return void res.end('export const s = 1;\n');
      if (req.url!.startsWith('/__pledge_ssr/app/broken.tsx')) {
        res.statusCode = 422;
        return void res.end('app/broken.tsx: Unexpected token (1:5)');
      }
      if (req.url!.includes('pledge.config')) {
        res.statusCode = 403;
        return void res.end('Access denied');
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    mkdirSync(join(root, 'app'), { recursive: true });
    // What runs comes from the server: the files only have to exist.
    for (const f of ['page.tsx', 'lib.ts', 'view.sprout.tsx', 'broken.tsx']) writeFileSync(join(root, 'app', f), 'not what runs <');
    writeFileSync(join(root, 'hooks.mjs'), DEV_SSR_HOOKS_SOURCE);
    const url = (f: string) => JSON.stringify(pathToFileURL(join(root, 'app', f)).href + '?v=0');
    const script = `
      import { register } from 'node:module';
      register(${JSON.stringify(pathToFileURL(join(root, 'hooks.mjs')).href)}, { data: {
        root: ${JSON.stringify(pathToFileURL(root + '/').href)},
        ssrUrl: 'http://127.0.0.1:${port}/__pledge_ssr/', token: 'tok-109', esbuildUrl: '', jsxImportSource: 'pledgestack/html',
      } });
      const page = await import(${url('page.tsx')});
      await import(${url('view.sprout.tsx')});
      const err = await import(${url('broken.tsx')}).then(() => 'loaded', (e) => e.message);
      // pledgepack refuses the config file to everyone; the server still reads its own.
      const config = await import(${JSON.stringify(pathToFileURL(join(root, 'pledge.config.ts')).href + '?v=0')});
      console.log(JSON.stringify([page.out, err, config.default.siteUrl]));
    `;
    writeFileSync(join(root, 'pledge.config.ts'), "type C = { siteUrl: string };\nexport default { siteUrl: 'https://acme.test' } satisfies C;\n");
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8' });
    const [out, err, siteUrl] = JSON.parse(stdout.trim().split('\n').pop()!);
    expect(out).toBe('pledgepack:2');
    expect(err).toMatch(/Unexpected token/);
    expect(siteUrl).toBe('https://acme.test');
    expect(requests.some((r) => r.url.includes('pledge.config'))).toBe(false);
    expect(requests.map((r) => r.url)).toEqual(expect.arrayContaining([
      '/__pledge_ssr/app/page.tsx?jsx=pledgestack/html',
      '/__pledge_ssr/app/lib.ts?jsx=pledgestack/html',
      // sprouts render with React
      '/__pledge_ssr/app/view.sprout.tsx?jsx=react',
    ]));
    expect(requests.every((r) => r.token === 'tok-109')).toBe(true);
  });

  it('falls back to esbuild when pledgepack is older than the endpoint (its SPA page answers)', async () => {
    const old = createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><div id="root"></div>');
    });
    await new Promise<void>((r) => old.listen(0, '127.0.0.1', () => r()));
    const dir = mkdtempSync(join(tmpdir(), 'pledge-ssr-old-'));
    try {
      const port = (old.address() as AddressInfo).port;
      writeFileSync(join(dir, 'hooks.mjs'), DEV_SSR_HOOKS_SOURCE);
      writeFileSync(join(dir, 'page.ts'), 'export const v: number = 7;');
      const esbuildUrl = pathToFileURL(createRequire(import.meta.url).resolve('esbuild')).href;
      const run = async (withEsbuild: boolean): Promise<unknown> => {
        const script = `
          import { register } from 'node:module';
          register(${JSON.stringify(pathToFileURL(join(dir, 'hooks.mjs')).href)}, { data: {
            root: ${JSON.stringify(pathToFileURL(dir + '/').href)},
            ssrUrl: 'http://127.0.0.1:${port}/__pledge_ssr/', esbuildUrl: ${JSON.stringify(withEsbuild ? esbuildUrl : '')},
          } });
          const v = await import(${JSON.stringify(pathToFileURL(join(dir, 'page.ts')).href + '?v=0')}).then((m) => m.v, (e) => e.message);
          console.log(JSON.stringify(v));
        `;
        const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, encoding: 'utf8' });
        return JSON.parse(stdout.trim().split('\n').pop()!);
      };
      expect(await run(true)).toBe(7);
      expect(await run(false)).toMatch(/Update pledgepack to 0\.6/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await new Promise<void>((r) => old.close(() => r()));
    }
  });

  // Moved from dev-startup.test.ts: that file's servers install the hook for a
  // pledgepack on port 1, and the hook is installed once per module instance.
  it('warms the dev SSR module hook with a generated module, no app code', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-devstart-'));
    try {
      expect(await prewarmDevSsr(dir)).toBe(true);
      const file = devWarmupModulePath(dir);
      expect(existsSync(file)).toBe(true);
      expect(file).toContain(join(dir, '.pledge'));
      expect(readFileSync(file, 'utf8')).toBe('export const warm: number = 1;\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
