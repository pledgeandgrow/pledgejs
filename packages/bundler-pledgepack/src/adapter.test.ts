import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

// The real adapter shells out to the native pledgepack binary. Replace the
// resolver so tests exercise adapter logic (failure reporting, production path
// resolution) without spawning processes.
vi.mock('./binary-resolver', () => ({
  resolveBinary: vi.fn(() => null),
  runPledgepack: vi.fn(() => { throw new Error('pledgepack binary not found (mocked)'); }),
  usesContractV3: vi.fn(() => false),
  pledgepackBinaryVersion: vi.fn(() => null),
  CONTRACT_V3_PLEDGEPACK_VERSION: '0.5.0',
}));

import { pledgepackAdapter, pledgepackAliasArgs, buildPledgepackAliasMap, forwardFiltered, collectServerEntryFiles, waitForServer } from './index';
import { runPledgepack } from './binary-resolver';
import { readFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.on('listening', () => resolve((server.address() as AddressInfo).port));
    server.listen(0, '127.0.0.1');
  });
}

describe('collectServerEntryFiles (server entry graph)', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pledge-entries-'));
    const app = join(dir, 'app');
    // Route conventions — these are the real entries.
    await mkdir(join(app, 'blog', '[slug]'), { recursive: true });
    await mkdir(join(app, 'api', 'users'), { recursive: true });
    await mkdir(join(app, 'components'), { recursive: true });
    await writeFile(join(app, 'page.tsx'), '');
    await writeFile(join(app, 'layout.tsx'), '');
    await writeFile(join(app, 'loading.tsx'), '');
    await writeFile(join(app, 'error.tsx'), '');
    await writeFile(join(app, 'not-found.tsx'), '');
    await writeFile(join(app, 'blog', '[slug]', 'page.tsx'), '');
    await writeFile(join(app, 'api', 'users', 'route.ts'), '');
    await writeFile(join(app, 'middleware.ts'), '');
    await writeFile(join(app, 'head.tsx'), '');
    await writeFile(join(app, 'opengraph-image.tsx'), '');
    // Top-level modules the server loads by path.
    await writeFile(join(app, 'instrumentation.ts'), '');
    await writeFile(join(app, 'feed.ts'), '');
    // Non-convention files — must NOT be entries (bundled via imports).
    await writeFile(join(app, 'utils.ts'), '');
    await writeFile(join(app, 'components', 'button.tsx'), '');
    await writeFile(join(app, 'blog', '[slug]', 'helpers.ts'), '');
    await writeFile(join(app, 'page.test.ts'), '');
    await writeFile(join(app, 'page.stories.tsx'), '');
    await writeFile(join(app, 'types.d.ts'), '');
    // Hidden/vendor dirs skipped.
    await mkdir(join(app, '.hidden'), { recursive: true });
    await writeFile(join(app, '.hidden', 'page.tsx'), '');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('collects every route convention plus instrumentation/feed', async () => {
    const files = await collectServerEntryFiles(join(dir, 'app'));
    const rel = files.map((f) => f.replace(join(dir, 'app'), '').replace(/^[\\/]+/, '').replace(/\\/g, '/')).sort();
    expect(rel).toEqual([
      'api/users/route.ts',
      'blog/[slug]/page.tsx',
      'error.tsx',
      'feed.ts',
      'head.tsx',
      'instrumentation.ts',
      'layout.tsx',
      'loading.tsx',
      'middleware.ts',
      'not-found.tsx',
      'opengraph-image.tsx',
      'page.tsx',
    ]);
  });
});

describe('waitForServer (dev-server handshake contract)', () => {
  let server: Server | null = null;

  afterAll(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
  });

  async function stubBundler(headers: Record<string, string> = {}): Promise<number> {
    server = createHttpServer((_req, res) => {
      res.writeHead(200, headers);
      res.end('{}');
    });
    return listen(server);
  }

  it('resolves once the dev server answers /__pledge_router', async () => {
    const port = await stubBundler();
    const requests: string[] = [];
    server!.on('request', (req) => requests.push(req.url ?? ''));
    await expect(waitForServer('127.0.0.1', port, 2000)).resolves.toBeUndefined();
    expect(requests).toContain('/__pledge_router');
  });

  it('warns on an X-Pledgepack-Schema-Version mismatch but still resolves', async () => {
    const port = await stubBundler({ 'X-Pledgepack-Schema-Version': '99' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(waitForServer('127.0.0.1', port, 2000)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('schema version 99'));
    warn.mockRestore();
  });

  it.each([['1', 1], ['2', 0], ['3', 0], ['4', 1]])('schema version %s gives %i warnings: every version the build reads is fine', async (version, warnings) => {
    const port = await stubBundler({ 'X-Pledgepack-Schema-Version': version });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await waitForServer('127.0.0.1', port, 2000);
      expect(warn).toHaveBeenCalledTimes(warnings);
    } finally {
      warn.mockRestore();
      await new Promise<void>((r) => server!.close(() => r()));
      server = null;
    }
  });

  it('rejects with an actionable error when nothing listens', async () => {
    // Find a free port, then close it so connections refuse.
    const probe = createHttpServer();
    const port = await listen(probe);
    await new Promise<void>((r) => probe.close(() => r()));
    await expect(waitForServer('127.0.0.1', port, 400)).rejects.toThrow(/did not start within 400ms/);
  });
});

describe('forwardFiltered (dev console output)', () => {
  it('drops the pledgepack startup banner but forwards everything else', async () => {
    const src = new PassThrough();
    const out = new PassThrough();
    let written = '';
    out.on('data', (c) => { written += c.toString(); });
    forwardFiltered(src, out);
    // Split across chunk boundaries on purpose — lines must be re-assembled.
    src.write('\n  \x1b[36mpledgepack\x1b[0m dev server starting...\n  \x1b[90m→\x1b[0m http://local');
    src.write('host:3001\n\n  \x1b[32mReady in 9ms\x1b[0m\n');
    src.write('WARN git cache unavailable\nerror: failed to transform app/page.tsx\n');
    src.end('[hmr] updated /app/page.tsx');
    await new Promise((r) => setImmediate(r));
    expect(written).not.toMatch(/dev server starting|3001|Ready in/);
    expect(written).toContain('WARN git cache unavailable');
    expect(written).toContain('error: failed to transform app/page.tsx');
    expect(written).toContain('[hmr] updated /app/page.tsx');
    expect(written).not.toMatch(/\n\s*\n/);
  });
});

describe('pledgepack adapter', () => {
  let dir: string;
  let config: PledgeConfig;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pledge-pp-'));
    config = { rootDir: dir, appDir: 'app', outDir: '.pledge' } as PledgeConfig;
    await mkdir(join(dir, 'app'), { recursive: true });
    await mkdir(join(dir, '.pledge', 'server'), { recursive: true });
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('identifies itself as pledgepack', () => {
    expect(pledgepackAdapter.name).toBe('pledgepack');
  });

  it('build returns a failed BuildResult (does not throw) when the binary is missing', async () => {
    const result = await pledgepackAdapter.build(config);
    expect(result.success).toBe(false);
    expect(result.error).toContain('binary not found');
    expect(result.outDir).toBe(join(dir, '.pledge'));
  });

  it('startDevServer throws an actionable error when the binary cannot be resolved', async () => {
    await expect(
      pledgepackAdapter.startDevServer(config, { port: 3000, bundlerPort: 4999, hostname: '127.0.0.1' }),
    ).rejects.toThrow(/PledgePack binary not found/);
  });

  describe('resolveProductionPath', () => {
    it('maps a source file to its built .js module', async () => {
      await mkdir(join(dir, '.pledge', 'server', 'about'), { recursive: true });
      const built = join(dir, '.pledge', 'server', 'about', 'page.js');
      await writeFile(built, 'export default 1');
      expect(pledgepackAdapter.resolveProductionPath!(join(dir, 'app', 'about', 'page.tsx'), config)).toBe(built);
    });

    it('falls back to .mjs when only that exists', async () => {
      await mkdir(join(dir, '.pledge', 'server', 'blog'), { recursive: true });
      const built = join(dir, '.pledge', 'server', 'blog', 'page.mjs');
      await writeFile(built, 'export default 1');
      expect(pledgepackAdapter.resolveProductionPath!(join(dir, 'app', 'blog', 'page.tsx'), config)).toBe(built);
    });

    it('prefers the route manifest when it names the file', async () => {
      await mkdir(join(dir, '.pledge', 'server', 'shop'), { recursive: true });
      const built = join(dir, '.pledge', 'server', 'shop', 'page.js');
      await writeFile(built, 'export default 1');
      await writeFile(
        join(dir, '.pledge', '__pledge_ps_manifest.json'),
        JSON.stringify({ schema_version: 1, frontend: [{ file: 'shop/page.tsx' }], api: [], backend: [] }),
      );
      expect(pledgepackAdapter.resolveProductionPath!(join(dir, 'app', 'shop', 'page.tsx'), config)).toBe(built);
    });

    it('throws a descriptive error when nothing was built', () => {
      expect(() => pledgepackAdapter.resolveProductionPath!(join(dir, 'app', 'missing', 'page.tsx'), config)).toThrow(
        /Production module not found[\s\S]*Did you run "pledge build"/,
      );
    });

    it('warns when the manifest schema_version is newer than the adapter understands', async () => {
      await new Promise((r) => setTimeout(r, 10)); // force a distinct mtime so the manifest cache invalidates
      await mkdir(join(dir, '.pledge', 'server', 'sv'), { recursive: true });
      const built = join(dir, '.pledge', 'server', 'sv', 'page.js');
      await writeFile(built, 'export default 1');
      const manifestPath = join(dir, '.pledge', '__pledge_ps_manifest.json');
      await writeFile(
        manifestPath,
        JSON.stringify({ schema_version: 99, frontend: [{ file: 'sv/page.tsx' }], api: [], backend: [] }),
      );
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(pledgepackAdapter.resolveProductionPath!(join(dir, 'app', 'sv', 'page.tsx'), config)).toBe(built);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('schema_version 99'));
      } finally {
        warn.mockRestore();
        await rm(manifestPath);
      }
    });
  });

  describe('config.alias', () => {
    it('builds root-anchored plain-prefix aliases', () => {
      const c = { ...config, alias: { '@lib/*': 'lib/*' } } as PledgeConfig;
      expect(buildPledgepackAliasMap(c)).toEqual({ '@lib': join(dir, 'lib') });
    });

    it('returns no flags when no aliases are configured', async () => {
      expect(await pledgepackAliasArgs(config)).toEqual([]);
    });

    it('writes a merged pledgepack config and points the binary at it', async () => {
      await writeFile(join(dir, 'pledge.json'), JSON.stringify({ resolve: { alias: { old: '/x' }, extensions: ['.ts'] }, mode: 'production' }));
      const c = { ...config, alias: { '@lib/*': 'lib/*' } } as PledgeConfig;
      const args = await pledgepackAliasArgs(c);
      expect(args[0]).toBe('--root');
      const cfgPath = args[args.indexOf('--config') + 1];
      const written = JSON.parse(await readFile(cfgPath, 'utf-8'));
      expect(written.mode).toBe('production');
      expect(written.resolve.extensions).toEqual(['.ts']);
      expect(written.resolve.alias).toEqual({ old: '/x', '@lib': join(dir, 'lib') });
      await rm(join(dir, 'pledge.json'));
    });

    it('build passes the alias config flags to the binary', async () => {
      const c = { ...config, alias: { '@lib/*': 'lib/*' } } as PledgeConfig;
      vi.mocked(runPledgepack).mockClear();
      await pledgepackAdapter.build(c);
      const args = vi.mocked(runPledgepack).mock.calls[0][0] as string[];
      expect(args).toContain('--config');
      expect(args).toContain('build');
    });
  });
});
