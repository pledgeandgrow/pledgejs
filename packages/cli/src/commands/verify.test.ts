import { describe, it, expect } from 'vitest';
import { join, resolve } from 'node:path';
import { planVerify, ensureSourceDateEpoch, VERIFY_OUT_DIR } from './verify';

describe('ROADMAP goal 96: pledge verify', () => {
  it('rebuilds into a sibling out dir with the same SOURCE_DATE_EPOCH and compares with verify-dist --against', () => {
    const root = resolve('/srv/app');
    const plan = planVerify({ rootDir: root, outDir: '.pledge', cliEntry: '/x/bin.js', binary: '/x/pledge', sourceDateEpoch: '1700000000' });
    expect(plan.dist).toBe(join(root, '.pledge'));
    expect(plan.rebuildOutDir).toBe(join(root, VERIFY_OUT_DIR));
    expect(plan.rebuild.args).toEqual(['/x/bin.js', 'build']);
    expect(plan.rebuild.env).toMatchObject({ PLEDGE_OUT_DIR: VERIFY_OUT_DIR, SOURCE_DATE_EPOCH: '1700000000', NODE_ENV: 'production' });
    expect(plan.compare).toEqual({ binary: '/x/pledge', args: ['verify-dist', join(root, '.pledge'), '--against', join(root, VERIFY_OUT_DIR)] });
  });

  it('verifies a deployed copy given with --dist', () => {
    const root = resolve('/srv/app');
    const plan = planVerify({ rootDir: root, outDir: '.pledge', dist: 'deployed', cliEntry: 'b', binary: 'p' });
    expect(plan.dist).toBe(resolve(root, 'deployed'));
  });

  it('keeps an explicit SOURCE_DATE_EPOCH and ignores junk', () => {
    expect(ensureSourceDateEpoch(process.cwd(), { SOURCE_DATE_EPOCH: '42' })).toBe('42');
    const env: NodeJS.ProcessEnv = { SOURCE_DATE_EPOCH: 'yesterday' };
    const v = ensureSourceDateEpoch(process.cwd(), env);
    // Inside this git checkout the commit time is used.
    if (v !== undefined) expect(v).toMatch(/^\d+$/);
  });
});
