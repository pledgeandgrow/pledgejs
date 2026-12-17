import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * SECURITY-100 G-64 / H-80 — native bundler binary trust chain:
 * `PLEDGEPACK_BINARY` overrides warn and can be sha256-pinned (fail closed),
 * and npm-resolved pledgepack packages below MIN_PLEDGEPACK_VERSION refuse
 * to execute.
 */

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  delete process.env.PLEDGEPACK_BINARY;
  delete process.env.PLEDGEPACK_BINARY_SHA256;
  vi.restoreAllMocks();
  vi.doUnmock('node:fs');
  vi.resetModules();
});

function fakeBinary(content = 'not-really-a-binary'): { path: string; sha: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pledge-binres-'));
  dirs.push(dir);
  const path = join(dir, 'pledgepack-override');
  writeFileSync(path, content);
  return { path, sha: createHash('sha256').update(content).digest('hex') };
}

describe('SECURITY-100 #64: PLEDGEPACK_BINARY override trust', () => {
  it('warns that an unpinned override bypasses npm verification', async () => {
    const { resolveBinary } = await import('./binary-resolver');
    const { path } = fakeBinary();
    process.env.PLEDGEPACK_BINARY = path;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveBinary()).toBe(path);
    expect(warn.mock.calls.join(' ')).toMatch(/override in use.*PLEDGEPACK_BINARY_SHA256/);
  });

  it('accepts an override whose digest matches PLEDGEPACK_BINARY_SHA256', async () => {
    const { resolveBinary } = await import('./binary-resolver');
    const { path, sha } = fakeBinary();
    process.env.PLEDGEPACK_BINARY = path;
    process.env.PLEDGEPACK_BINARY_SHA256 = sha.toUpperCase();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveBinary()).toBe(path);
  });

  it('hard-fails on a digest mismatch — a swapped binary never runs', async () => {
    const { resolveBinary } = await import('./binary-resolver');
    const { path } = fakeBinary('swapped');
    process.env.PLEDGEPACK_BINARY = path;
    process.env.PLEDGEPACK_BINARY_SHA256 = '0'.repeat(64);
    expect(() => resolveBinary()).toThrow(/sha256 mismatch/);
  });

  it('rejects an override pointing at a missing file', async () => {
    const { resolveBinary } = await import('./binary-resolver');
    process.env.PLEDGEPACK_BINARY = join(tmpdir(), 'definitely-missing-pledgepack-bin');
    expect(() => resolveBinary()).toThrow(/does not exist/);
  });
});

describe('SECURITY-100 #80: npm-resolved pledgepack version floor', () => {
  it('pins the floor at 0.5.0 (CONTRACT-V3, ROADMAP goal 19)', async () => {
    const { MIN_PLEDGEPACK_VERSION } = await import('./binary-resolver');
    expect(MIN_PLEDGEPACK_VERSION).toBe('0.5.0');
  });

  it('refuses a resolved package below the floor, past the candidate-fallback catch', async () => {
    vi.resetModules();
    vi.doMock('node:fs', async (importOriginal) => {
      const real = await importOriginal<typeof import('node:fs')>();
      return {
        ...real,
        readFileSync: ((p: unknown, ...rest: unknown[]) => {
          if (typeof p === 'string' && /[\\/]pledgepack[\\/]package\.json$/.test(p)) {
            return JSON.stringify({ name: 'pledgepack', version: '0.4.9' });
          }
          return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
        }) as typeof real.readFileSync,
      };
    });
    const { resolveBinary } = await import('./binary-resolver');
    expect(() => resolveBinary()).toThrow(/below the minimum trusted version 0\.5\.0/);
  });

  it('finds a source-built binary in target/release, then target/debug (bug 29)', async () => {
    const exe = process.platform === 'win32' ? 'pledge.exe' : 'pledge';
    for (const profile of ['release', 'debug']) {
      vi.resetModules();
      vi.doMock('node:fs', async (importOriginal) => {
        const real = await importOriginal<typeof import('node:fs')>();
        const want = new RegExp(`[\\\\/]pledgepack[\\\\/]target[\\\\/]${profile}[\\\\/]${exe.replace('.', '\\.')}$`);
        return {
          ...real,
          existsSync: ((p: unknown) => typeof p === 'string' && want.test(p)) as typeof real.existsSync,
          readFileSync: ((p: unknown, ...rest: unknown[]) => {
            if (typeof p === 'string' && /[\\/]pledgepack[\\/]package\.json$/.test(p)) {
              return JSON.stringify({ name: 'pledgepack', version: '0.5.0' });
            }
            return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
          }) as typeof real.readFileSync,
        };
      });
      const { resolveBinary } = await import('./binary-resolver');
      expect(resolveBinary()?.replace(/\\/g, '/')).toMatch(new RegExp(`/pledgepack/target/${profile}/${exe}$`));
      vi.doUnmock('node:fs');
    }
  });

  it('does not trip the floor for a package at the floor', async () => {
    vi.resetModules();
    vi.doMock('node:fs', async (importOriginal) => {
      const real = await importOriginal<typeof import('node:fs')>();
      return {
        ...real,
        readFileSync: ((p: unknown, ...rest: unknown[]) => {
          if (typeof p === 'string' && /[\\/]pledgepack[\\/]package\.json$/.test(p)) {
            return JSON.stringify({ name: 'pledgepack', version: '0.5.0' });
          }
          return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
        }) as typeof real.readFileSync,
      };
    });
    const { resolveBinary } = await import('./binary-resolver');
    expect(() => resolveBinary()).not.toThrow();
  });
});
