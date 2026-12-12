import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

// The native binary is not exercised — resolve/run are stubbed so adapter.build
// reaches the JS-side server/client bundling stages.
vi.mock('./binary-resolver', () => ({
  resolveBinary: vi.fn(() => 'C:\\fake\\pledgepack.exe'),
  runPledgepack: vi.fn(async () => undefined),
  usesContractV3: vi.fn(() => false),
  pledgepackBinaryVersion: vi.fn(() => null),
  CONTRACT_V3_PLEDGEPACK_VERSION: '0.6.0',
}));

// esbuild is the real bundler at runtime; here we capture every invocation so
// tests can assert on the generated client entry instead of bundling.
interface CapturedPlugin {
  setup: (build: {
    onResolve: (o: { filter: RegExp }, cb: () => { path: string; namespace: string }) => void;
    onLoad: (o: { filter: RegExp; namespace: string }, cb: () => { contents: string }) => void;
  }) => void;
}
interface CapturedCall {
  stdin?: { contents: string; resolveDir: string };
  entryPoints?: string[];
  plugins?: CapturedPlugin[];
  outfile?: string;
  define?: Record<string, string>;
  minify?: boolean;
}
const mockEsbuildCalls: CapturedCall[] = [];
vi.mock('esbuild', () => ({
  build: vi.fn(async (opts: CapturedCall) => {
    mockEsbuildCalls.push(opts);
  }),
}));

import { pledgepackAdapter } from './index';
import 'pledgestack-renderer-react';

describe('production client bundle', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pledge-pp-fw-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it('emits the React hydration entry', async () => {
    const app = join(dir, 'react-app');
    await mkdir(app, { recursive: true });
    await writeFile(join(app, 'page.tsx'), 'export default function Page() { return null; }');
    mockEsbuildCalls.length = 0;

    const config = { rootDir: dir, appDir: 'react-app', outDir: '.pledge', framework: 'react' } as PledgeConfig;
    const result = await pledgepackAdapter.build(config);

    expect(result.success).toBe(true);
    const client = mockEsbuildCalls.find((c) => c.stdin?.contents);
    expect(client).toBeDefined();
    expect(client!.stdin!.contents).toContain('hydrateRoot');
    expect(client!.stdin!.contents).toContain('RouterProvider');
    // React's entry embeds the route map directly — no virtual router module.
    expect(client!.plugins ?? []).toHaveLength(0);
    expect(client!.stdin!.contents).toContain('"/"');
  });

  // Regression: without a build-time NODE_ENV and minification the hydration
  // bundle shipped React's development build (1.25 MB on the default
  // template, ~5x the JS budget report).
  it('folds NODE_ENV to production and minifies the hydration bundle', async () => {
    const app = join(dir, 'react-app-prod');
    await mkdir(app, { recursive: true });
    await writeFile(join(app, 'page.tsx'), 'export default function Page() { return null; }');
    mockEsbuildCalls.length = 0;

    const config = { rootDir: dir, appDir: 'react-app-prod', outDir: '.pledge', framework: 'react' } as PledgeConfig;
    await pledgepackAdapter.build(config);

    const client = mockEsbuildCalls.find((c) => c.stdin?.contents);
    expect(client?.define?.['process.env.NODE_ENV']).toBe('"production"');
    expect(client?.minify).toBe(true);
  });
});
