import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareVersions, updatePackageVersion } from './upgrade';

describe('pledge upgrade — react report (bug 34)', () => {
  const run = async (react: string | undefined) => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-upgrade-'));
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { pledgestack: '^0.1.0', ...(react ? { react, 'react-dom': react } : {}) } }));
      const r = await updatePackageVersion(dir, '1.0.0');
      return { r, pkg: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it('says "updated" when it moved react to v19, "current" when it was already there', async () => {
    expect((await run('^18.2.0')).r.react).toBe('updated');
    const old1819 = await run('^18.19.0');
    expect(old1819.r.react).toBe('updated');
    expect(old1819.pkg.dependencies.react).toBe('^19.0.0');
    expect((await run('^19.2.0')).r.react).toBe('current');
    expect((await run(undefined)).r.react).toBe('absent');
  });
});

describe('pledge upgrade — compareVersions', () => {
  it('orders plain versions', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.2.4', '1.2.3')).toBe(1);
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
  });

  it('orders prereleases below their release and numerically among themselves', () => {
    expect(compareVersions('1.0.0-rc.0', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0-rc.9')).toBe(1);
    expect(compareVersions('1.0.0-rc.2', '1.0.0-rc.10')).toBe(-1);
    expect(compareVersions('1.0.0-rc.1', '1.0.0-rc.1')).toBe(0);
    expect(compareVersions('1.0.0-alpha', '1.0.0-rc.1')).toBe(-1);
    expect(compareVersions('1.0.0-rc.1', '0.1.12')).toBe(1);
  });
});

describe('pledge upgrade — no dead codemod path', () => {
  it('does not contain the removed implicit codemod stage', () => {
    const src = readFileSync(new URL('./upgrade.ts', import.meta.url), 'utf-8');
    expect(src).not.toMatch(/getApplicableCodemods|runUpgradeCodemods|runCodemod\(/);
  });
});

describe('pledge upgrade — getLatestVersion', () => {
  it('returns null (not "0.0.0") when the registry is unreachable', async () => {
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFileSync: () => {
        throw new Error('ENOTFOUND registry.npmjs.org');
      },
    }));
    const { getLatestVersion } = await import('./upgrade');
    expect(getLatestVersion()).toBeNull();
    vi.doUnmock('node:child_process');
  });

  it('returns the trimmed version from npm', async () => {
    vi.resetModules();
    vi.doMock('node:child_process', () => ({ execFileSync: () => '1.2.3\n' }));
    const { getLatestVersion } = await import('./upgrade');
    expect(getLatestVersion()).toBe('1.2.3');
    vi.doUnmock('node:child_process');
  });
});
