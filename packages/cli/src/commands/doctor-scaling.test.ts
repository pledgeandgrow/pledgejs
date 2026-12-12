/**
 * ROADMAP-2 goal 184: `pledge doctor` fails a multi-instance config that
 * keeps sessions, rate limits, caches or jobs in process memory.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import type { Diagnostic } from './doctor';
import { doctorCommand, runDoctorChecks } from './doctor';
import { checkHorizontalScaling, configuredInstances, findMemoryStores } from './doctor-scaling';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

function app(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-doctor-scaling-'));
  dirs.push(root);
  mkdirSync(join(root, 'app'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'x', type: 'module', dependencies: { react: '^19.0.0' } }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const shared = { shared: true, async consume() { return { allowed: true, remaining: 1, retryAfterMs: 0 }; } };

function config(root: string, extra: Partial<PledgeConfig>): PledgeConfig {
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', ...extra,
  } as unknown as PledgeConfig;
}

const errors = (d: Diagnostic[]) => d.filter((x) => x.level === 'error' && x.category === 'Scaling').map((x) => x.message);

describe('goal 184: horizontal scaling checklist', () => {
  it('fails a multi-instance config that uses process memory for sessions, rate limits, caches and jobs', () => {
    const root = app({
      'lib/jobs.ts': "import { createQueue } from '@pledgestack/kit';\nexport const queue = createQueue();\n",
      'lib/webhooks.ts': "import { memoryIdempotencyStore } from '@pledgestack/kit';\nexport const seen = memoryIdempotencyStore();\n",
    });
    const d: Diagnostic[] = [];
    checkHorizontalScaling(config(root, { instances: 3, session: { secret: 'x'.repeat(40), store: 'memory' } as never }), d, { env: {} });
    const e = errors(d);
    expect(e.some((m) => /sessions use the 'memory' store/.test(m))).toBe(true);
    expect(e.some((m) => /rate limits use the per-process memory store: the effective limit is 3×/.test(m))).toBe(true);
    expect(e.some((m) => /jobs use process memory: createQueue\(\) without a backend .* in lib\/jobs\.ts/.test(m))).toBe(true);
    expect(e.some((m) => /caches use process memory: memoryIdempotencyStore\(\)/.test(m))).toBe(true);
  });

  it('`pledge doctor` exits 1 on that config', async () => {
    const root = app({ 'lib/jobs.ts': "import { createQueue } from '@pledgestack/kit';\nexport const queue = createQueue({ pollMs: 500 });\n" });
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(doctorCommand(config(root, { instances: 2, rateLimit: { store: shared } as never }))).rejects.toThrow('exit 1');
    expect(exit).toHaveBeenCalledWith(1);
    const d = await runDoctorChecks(config(root, { instances: 2, rateLimit: { store: shared } as never }));
    expect(errors(d)).toEqual([expect.stringMatching(/jobs use process memory: createQueue\(\{\.\.\.\}\) without a backend/)]);
  });

  it('passes when every store is shared', () => {
    const root = app({
      'lib/jobs.ts': "import { createQueue, sqlJobBackend, sqlScheduleStore } from '@pledgestack/kit';\n// memoryJobBackend() is for tests only\nexport const queue = createQueue({ backend: sqlJobBackend(db), pollMs: 500 });\n",
    });
    const d: Diagnostic[] = [];
    checkHorizontalScaling(config(root, { instances: 4, session: { secret: 'x'.repeat(40), store: 'redis' } as never, rateLimit: { store: shared } as never }), d, { env: {} });
    expect(errors(d)).toEqual([]);
    expect(d).toContainEqual(expect.objectContaining({ level: 'ok', message: expect.stringContaining('instances: 4') }));
  });

  it('a single instance is not checked; PLEDGE_INSTANCES overrides the config', () => {
    const root = app({ 'lib/q.ts': 'export const q = createQueue();' });
    const d: Diagnostic[] = [];
    checkHorizontalScaling(config(root, {}), d, { env: {} });
    expect(d).toEqual([expect.objectContaining({ level: 'info' })]);
    expect(configuredInstances({ instances: 1 }, { PLEDGE_INSTANCES: '6' })).toBe(6);
    expect(configuredInstances({ instances: 2 }, {})).toBe(2);
    expect(configuredInstances({}, { PLEDGE_INSTANCES: 'nope' })).toBe(1);
    const d2: Diagnostic[] = [];
    checkHorizontalScaling(config(root, { rateLimit: false }), d2, { env: { PLEDGE_INSTANCES: '2' } });
    expect(errors(d2)).toHaveLength(1);
  });

  it('stateless cookie sessions warn (not revocable) but do not fail', () => {
    const root = app();
    const d: Diagnostic[] = [];
    checkHorizontalScaling(config(root, { instances: 2, rateLimit: false, session: { secret: 'x'.repeat(40) } as never }), d, { env: {} });
    expect(errors(d)).toEqual([]);
    expect(d.some((x) => x.level === 'warning' && /cannot be revoked/.test(x.message))).toBe(true);
  });

  it('findMemoryStores ignores comments and test files', () => {
    const root = app({
      'lib/a.ts': '/* memoryReplayStore() */\n// createQueue()\nexport {};\n',
      'lib/a.test.ts': 'createQueue();',
      'app/actions.ts': 'const r = memoryReplayStore();',
    });
    expect(findMemoryStores(root).map((f) => f.file)).toEqual(['app/actions.ts']);
  });
});
