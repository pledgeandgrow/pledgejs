import { describe, it, expect } from 'vitest';
import { join, resolve } from 'node:path';
import { planVerify, ensureSourceDateEpoch, VERIFY_OUT_DIR } from './verify';

describe('ROADMAP goal 96: pledge verify', () => {
  it('parks the existing build, rebuilds in place with the same SOURCE_DATE_EPOCH and compares with verify-dist --against', () => {
    const root = resolve('/srv/app');
    const plan = planVerify({ rootDir: root, outDir: '.pledge', cliEntry: '/x/bin.js', binary: '/x/pledge', sourceDateEpoch: '1700000000' });
    expect(plan.parkedOutDir).toBe(join(root, VERIFY_OUT_DIR));
    expect(plan.dist).toBe(join(root, VERIFY_OUT_DIR));
    expect(plan.freshOutDir).toBe(join(root, '.pledge'));
    expect(plan.rebuild.args).toEqual(['/x/bin.js', 'build']);
    expect(plan.rebuild.env).toEqual({ SOURCE_DATE_EPOCH: '1700000000', NODE_ENV: 'production' });
    expect(plan.compare).toEqual({ binary: '/x/pledge', args: ['verify-dist', join(root, VERIFY_OUT_DIR), '--against', join(root, '.pledge')] });
  });

  it('verifies a deployed copy given with --dist', () => {
    const root = resolve('/srv/app');
    const plan = planVerify({ rootDir: root, outDir: '.pledge', dist: 'deployed', cliEntry: 'b', binary: 'p' });
    expect(plan.dist).toBe(resolve(root, 'deployed'));
    expect(plan.parkedOutDir).toBeNull();
  });

  it('keeps an explicit SOURCE_DATE_EPOCH and ignores junk', async () => {
    expect(await ensureSourceDateEpoch(process.cwd(), { SOURCE_DATE_EPOCH: '42' }, Promise.resolve({ time: '7', short: 'abc' }))).toBe('42');
    const env: NodeJS.ProcessEnv = { SOURCE_DATE_EPOCH: 'yesterday' };
    const v = await ensureSourceDateEpoch(process.cwd(), env);
    // Inside this git checkout the commit time is used.
    if (v !== undefined) expect(v).toMatch(/^\d+$/);
  });
});
