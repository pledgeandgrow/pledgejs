import { describe, it, expect, vi, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertProductionBundler, isBrokenModule } from './build';

describe('a page the build cannot load', () => {
  it('fails the build when it can never load, not when its own code throws', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-broken-'));
    // Node's own errors: vitest would load the file through its loader.
    const verdict = (name: string, code: string) => {
      writeFileSync(join(dir, name), code);
      const script = `import(${JSON.stringify(pathToFileURL(join(dir, name)).href)}).catch((e) => console.log(JSON.stringify({ name: e.name, code: e.code, message: e.message })))`;
      const { stdout } = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
      return isBrokenModule(Object.assign(new Error(), JSON.parse(stdout)));
    };
    try {
      expect(verdict('missing.mjs', "import 'no-such-package';")).toBe(true);
      expect(verdict('export.mjs', "import { nope } from 'node:fs';")).toBe(true);
      expect(verdict('env.mjs', "throw new Error('DATABASE_URL is not set');")).toBe(false);
      expect(isBrokenModule(new Error('Production module not found: /app/.pledge/server/page.js'))).toBe(true);
      expect(isBrokenModule(undefined)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('assertProductionBundler (1.0 bundler policy)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows pledgepack unconditionally', () => {
    expect(() => assertProductionBundler('pledgepack', {})).not.toThrow();
  });

  it('refuses a Vite production build without the escape hatch', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit(${code})`);
    }) as typeof process.exit);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => assertProductionBundler('vite', {})).toThrow('exit(1)');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('allows a Vite build with PLEDGE_ALLOW_VITE_BUILD=1 (unsupported escape hatch)', () => {
    expect(() =>
      assertProductionBundler('vite', { PLEDGE_ALLOW_VITE_BUILD: '1' }),
    ).not.toThrow();
  });

  it('ignores PLEDGE_ALLOW_VITE_BUILD under security: "strict"', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit(${code})`);
    }) as typeof process.exit);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() =>
      assertProductionBundler('vite', { PLEDGE_ALLOW_VITE_BUILD: '1' }, 'strict'),
    ).toThrow('exit(1)');
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe('ROADMAP goal 11: Tailwind is opt-in by dependency', () => {
  it('does not generate tailwind.config.ts when tailwindcss is not installed', async () => {
    const { mkdtempSync, existsSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { ensureTailwindConfig, isTailwindInstalled } = await import('../tailwind');
    const dir = mkdtempSync(join(tmpdir(), 'pledge-tw-'));
    try {
      writeFileSync(join(dir, 'package.json'), '{"name":"x","private":true}');
      expect(isTailwindInstalled(dir)).toBe(false);
      expect(await ensureTailwindConfig(dir)).toBe(false);
      expect(existsSync(join(dir, 'tailwind.config.ts'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
