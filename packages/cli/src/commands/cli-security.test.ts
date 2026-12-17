import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import type { Diagnostic } from './doctor';

/**
 * SECURITY-100 Section G — CLI hardening: no shell spawns (62), upgrade
 * provenance warning (66), doctor security posture (68), dev bind posture (70).
 */

const packagesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) out.push(...sourceFiles(p));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
  return out;
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('SECURITY-100 #62: no shell-interpreted spawns in cli / create-pledge-app', () => {
  const files = [
    ...sourceFiles(join(packagesDir, 'cli', 'src')),
    ...sourceFiles(join(packagesDir, 'create-pledge-app', 'src')),
  ];

  it('no shell: true, execSync or exec() from child_process', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = stripComments(readFileSync(f, 'utf-8'));
      if (/shell\s*:\s*true/.test(src) || /\bexecSync\b/.test(src)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it('child_process is only used through argv-array APIs', () => {
    const allowed = new Set(['spawn', 'execFile', 'execFileSync', 'spawnSync']);
    const used: string[] = [];
    for (const f of files) {
      const src = stripComments(readFileSync(f, 'utf-8'));
      const re = /import\s*\{([^}]*)\}\s*from\s*['"](?:node:)?child_process['"]|\bconst\s*\{([^{}]*)\}\s*=\s*(?:require|await import)\(\s*['"](?:node:)?child_process['"]\s*\)/g;
      for (const m of src.matchAll(re)) {
        for (const name of (m[1] ?? m[2] ?? '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
          used.push(name);
        }
      }
      // A namespace/default import would hide exec/execSync behind cp.exec.
      expect(src).not.toMatch(/import\s+\*\s+as\s+\w+\s+from\s+['"](?:node:)?child_process['"]/);
    }
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((n) => !allowed.has(n))).toEqual([]);
  });

  it('pmInvocation runs .cmd shims through cmd.exe on Windows and refuses shell syntax', async () => {
    const { pmInvocation } = await import('./init');
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const win = pmInvocation('npm', ['view', 'pledgestack@1.2.3', 'version']);
      expect(win.file.toLowerCase()).toMatch(/cmd(\.exe)?$/);
      expect(win.args).toEqual(['/d', '/s', '/c', 'npm view pledgestack@1.2.3 version']);
      expect(pmInvocation('bun', ['install'])).toEqual({ file: 'bun', args: ['install'] });
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(pmInvocation('npm', ['install'])).toEqual({ file: 'npm', args: ['install'] });
      for (const bad of ['a&b', 'x|y', '"q"', '%PATH%', 'a b', '^c', '<in']) {
        expect(() => pmInvocation('npm', ['view', bad])).toThrow(/refusing/);
      }
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('pmInvocation actually spawns npm on this platform (EINVAL on Windows before)', async () => {
    const { execFileSync } = await import('node:child_process');
    const { pmInvocation } = await import('./init');
    const inv = pmInvocation('npm', ['--version']);
    const out = execFileSync(inv.file, inv.args, { encoding: 'utf-8', timeout: 60_000 });
    expect(out.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 70_000);
});

describe('SECURITY-100 #66: pledge upgrade warns on unprovenanced releases', () => {
  afterEach(() => {
    vi.doUnmock('node:child_process');
    vi.resetModules();
    vi.restoreAllMocks();
  });

  async function runWith(packument: unknown | Error): Promise<{ out: string; argv: unknown[] }> {
    vi.resetModules();
    const argv: unknown[] = [];
    vi.doMock('node:child_process', () => ({
      execFileSync: (...args: unknown[]) => {
        argv.push(args);
        if (packument instanceof Error) throw packument;
        return JSON.stringify(packument);
      },
    }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { warnIfUnprovenanced } = await import('./upgrade');
    warnIfUnprovenanced('9.9.9');
    return { out: log.mock.calls.flat().join('\n'), argv };
  }

  it('warns when dist.attestations is absent', async () => {
    const { out, argv } = await runWith({ dist: { integrity: 'sha512-x' } });
    expect(out).toMatch(/no npm provenance attestations/);
    // Probes the exact target version via argv, never a shell string.
    expect(JSON.stringify(argv)).toContain('pledgestack@9.9.9');
  });

  it('stays quiet for a provenanced release', async () => {
    const { out } = await runWith({ dist: { integrity: 'sha512-x', attestations: { url: 'https://registry/x' } } });
    expect(out).toBe('');
  });

  it('a probe failure never blocks the upgrade', async () => {
    const { out } = await runWith(new Error('ENOTFOUND'));
    expect(out).toBe('');
  });
});

describe('SECURITY-100 #68: pledge doctor security posture', () => {
  const saved = { ...process.env };
  let dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs = [];
    for (const k of ['PLEDGE_SECRET', 'PLEDGE_SESSION_SECRET', 'NODE_ENV', 'DEBUG', 'PLEDGE_DEBUG', 'PLEDGE_TRACE', 'PLEDGEPACK_BINARY', 'PLEDGEPACK_BINARY_SHA256']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function posture(files: Record<string, string>) {
    const root = mkdtempSync(join(tmpdir(), 'pledge-doctor-'));
    dirs.push(root);
    for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
    const { checkSecurityPosture } = await import('./doctor');
    const diags: Diagnostic[] = [];
    checkSecurityPosture({ rootDir: root } as PledgeConfig, diags);
    return diags.filter((d) => d.category === 'Security');
  }

  it('flags .env files that .gitignore does not cover', async () => {
    delete process.env.PLEDGE_SECRET;
    const bad = await posture({ '.env': 'DATABASE_URL=x' });
    expect(bad.some((d) => d.level === 'warning' && /\.gitignore does not ignore/.test(d.message))).toBe(true);
    const good = await posture({ '.env': 'DATABASE_URL=x', '.gitignore': 'node_modules\n.env*\n' });
    expect(good.some((d) => d.level === 'ok' && /\.gitignore covers/.test(d.message))).toBe(true);
  });

  it('flags missing and weak/default secrets', async () => {
    delete process.env.PLEDGE_SECRET;
    delete process.env.PLEDGE_SESSION_SECRET;
    expect((await posture({})).some((d) => /No PLEDGE_SECRET/.test(d.message))).toBe(true);
    process.env.PLEDGE_SECRET = 'changeme';
    expect((await posture({})).some((d) => d.level === 'warning' && /weak or default/.test(d.message))).toBe(true);
    process.env.PLEDGE_SECRET = 'a'.repeat(16);
    expect((await posture({})).some((d) => d.level === 'warning' && /weak or default/.test(d.message))).toBe(true);
    process.env.PLEDGE_SECRET = 'k7Q2xV9mR4tW8yB1nC6hJ3pL5sD0fG2aZ';
    expect((await posture({})).some((d) => d.level === 'ok' && /secret is configured/.test(d.message))).toBe(true);
  });

  it('flags debug flags under NODE_ENV=production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.PLEDGE_DEBUG = '1';
    const diags = await posture({});
    expect(diags.some((d) => d.level === 'warning' && /Debug flags set in production: PLEDGE_DEBUG/.test(d.message))).toBe(true);
  });

  it('flags an unpinned PLEDGEPACK_BINARY override', async () => {
    process.env.PLEDGEPACK_BINARY = '/tmp/pp';
    delete process.env.PLEDGEPACK_BINARY_SHA256;
    expect((await posture({})).some((d) => d.level === 'warning' && /without PLEDGEPACK_BINARY_SHA256/.test(d.message))).toBe(true);
    process.env.PLEDGEPACK_BINARY_SHA256 = 'f'.repeat(64);
    expect((await posture({})).some((d) => d.level === 'ok' && /sha256-pinned/.test(d.message))).toBe(true);
  });
});

describe('SECURITY-100 #70: pledge dev bind posture', () => {
  it('stays silent on loopback hosts', async () => {
    const { devBindWarning } = await import('./dev');
    for (const h of ['localhost', '127.0.0.1', '::1', 'app.localhost']) expect(devBindWarning(h)).toBeNull();
  });

  it('warns loudly on non-loopback binds', async () => {
    const { devBindWarning } = await import('./dev');
    for (const h of ['0.0.0.0', '192.168.1.20', '::', 'devbox.lan']) {
      expect(devBindWarning(h)).toMatch(/exposed to the network/);
    }
  });

  it('defaults to localhost and routes the chosen host through the warning', () => {
    const src = readFileSync(join(packagesDir, 'cli', 'src', 'commands', 'dev.ts'), 'utf-8');
    expect(src).toContain("const hostname = options.hostname ?? 'localhost';");
    expect(src).toMatch(/devBindWarning\(hostname\)/);
  });
});
