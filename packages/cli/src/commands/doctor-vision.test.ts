/**
 * ROADMAP goal 89: `pledge doctor` covers the vision — one named test per
 * check: capabilities, secrets (PUBLIC_ rule + Secret usage), CSP/unsafe
 * opt-outs, session mode, pledgepack version, production rate-limit store.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import type { Diagnostic } from './doctor';
import {
  checkCapabilities, checkSecrets, checkCspAndOptOuts, checkSessionMode, checkPledgepackVersion,
  checkRateLimitStore, checkVisionPosture, versionBelow,
} from './doctor-vision';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'pledge-doctor-vision-'));
  dirs.push(d);
  return d;
}
function run(fn: (d: Diagnostic[]) => void): Diagnostic[] {
  const d: Diagnostic[] = [];
  fn(d);
  return d;
}
const levels = (d: Diagnostic[]) => d.map((x) => x.level);

describe('goal 89: capabilities (declared vs default)', () => {
  it('no declaration → info with the default, plus a warning for the bare net default', () => {
    const d = run((x) => checkCapabilities({}, x));
    expect(d[0]).toMatchObject({ level: 'info', message: expect.stringContaining('[db, env, net]') });
    expect(d.some((x) => x.level === 'warning' && /bare `net`/.test(x.message))).toBe(true);
  });

  it('strict default is empty; host-qualified declarations are ok', () => {
    expect(levels(run((x) => checkCapabilities({ security: 'strict' }, x)))).toEqual(['info']);
    expect(levels(run((x) => checkCapabilities({ capabilities: { defaultApp: ['db', 'env', 'net:api.example'] } }, x)))).toEqual(['ok']);
  });

  it('flags package defaults and broad per-module grants', () => {
    const d = run((x) => checkCapabilities({
      capabilities: { defaultApp: ['env'], defaultPackage: ['net'], packages: { sharp: ['process'] }, modules: { 'lib/**': ['fs:read:data'] } },
    }, x));
    expect(d.filter((x) => x.level === 'warning').map((x) => x.message).join('\n')).toMatch(/npm packages get \[net\][\s\S]*packages\["sharp"\] grants broad capability process/);
  });
});

describe('goal 89: secrets — PUBLIC_ prefix rule and Secret usage', () => {
  it('a secret-looking PUBLIC_ variable is an error', () => {
    const root = tmp();
    writeFileSync(join(root, '.env'), 'PLEDGE_PUBLIC_SITE_NAME=Shop\nPUBLIC_STRIPE_SECRET_KEY=sk_live_x\nexport PLEDGE_PUBLIC_API_TOKEN=abc\n');
    const d = run((x) => checkSecrets({ rootDir: root, appDir: 'app' }, x));
    expect(d[0].level).toBe('error');
    expect(d[0].message).toContain('PUBLIC_STRIPE_SECRET_KEY (.env)');
    expect(d[0].message).toContain('PLEDGE_PUBLIC_API_TOKEN (.env)');
    expect(d[0].message).not.toContain('SITE_NAME');
  });

  it('raw process.env secret reads warn; secretFromEnv() is ok', () => {
    const root = tmp();
    mkdirSync(join(root, 'app', 'api'), { recursive: true });
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'app', 'api', 'route.ts'), "const k = process.env.STRIPE_SECRET_KEY; const u = process.env['DATABASE_URL']; const p = process.env.PORT;");
    let d = run((x) => checkSecrets({ rootDir: root, appDir: 'app' }, x));
    expect(d.map((x) => x.level)).toEqual(['ok', 'warning']);
    expect(d[1].message).toContain('STRIPE_SECRET_KEY');
    expect(d[1].message).toContain('DATABASE_URL');
    expect(d[1].message).not.toContain('PORT');

    writeFileSync(join(root, 'app', 'api', 'route.ts'), "import { secretFromEnv } from '@pledgestack/secret'; const k = secretFromEnv('STRIPE_SECRET_KEY');");
    d = run((x) => checkSecrets({ rootDir: root, appDir: 'app' }, x));
    expect(d.map((x) => x.level)).toEqual(['ok', 'ok']);
    expect(d[1].message).toContain('secretFromEnv');
  });
});

describe('goal 89: CSP and unsafe opt-outs', () => {
  it('reports each listSecurityOptOuts entry', () => {
    const d = run((x) => checkCspAndOptOuts({ unsafe: { trustedTypes: false, fullIpLogging: true }, cspReportOnly: true }, x));
    expect(d.map((x) => x.message)).toEqual([
      'Security opt-out: unsafe.trustedTypes: Trusted Types are not enforced',
      'Security opt-out: unsafe.fullIpLogging: full client IP addresses are written to logs',
      'Security opt-out: CSP is report-only (not enforced)',
    ]);
    expect(levels(d)).toEqual(['warning', 'warning', 'warning']);
  });

  it('a weak custom CSP warns; the default with no opt-outs is ok', () => {
    expect(run((x) => checkCspAndOptOuts({ csp: { 'script-src': "'self' 'unsafe-inline'" } }, x))[0].level).toBe('warning');
    expect(run((x) => checkCspAndOptOuts({ csp: { 'script-src': "'self'" } }, x))[0].level).toBe('ok');
    expect(run((x) => checkCspAndOptOuts({}, x))).toEqual([expect.objectContaining({ level: 'ok', message: expect.stringContaining('Default CSP') })]);
  });
});

describe('goal 89: session mode', () => {
  it('stateless and memory sessions warn (not revocable); a store is ok', () => {
    expect(run((x) => checkSessionMode({}, x))[0].level).toBe('info');
    expect(run((x) => checkSessionMode({ session: {} } as never, x))[0]).toMatchObject({ level: 'warning', message: expect.stringContaining('cannot be revoked') });
    expect(run((x) => checkSessionMode({ session: { store: 'memory' } } as never, x, { production: true }))[0]).toMatchObject({ level: 'warning', message: expect.stringContaining("'memory'") });
    expect(run((x) => checkSessionMode({ session: { store: 'memory' } } as never, x, { env: {} }))[0]).toMatchObject({ level: 'info', message: expect.stringContaining('fine in development') });
    expect(run((x) => checkSessionMode({ session: { store: 'redis' } } as never, x))[0]).toMatchObject({ level: 'ok', message: expect.stringContaining('revocable') });
  });
});

describe('goal 89: pledgepack version vs MIN_PLEDGEPACK_VERSION', () => {
  it('compares versions', () => {
    expect(versionBelow('0.4.2', '0.5.0')).toBe(true);
    expect(versionBelow('0.5.0', '0.5.0')).toBe(false);
    expect(versionBelow('1.0.0-rc.1', '0.5.0')).toBe(false);
  });

  it('below minimum → error; missing → warning; ok otherwise; other bundlers → info', () => {
    const root = tmp();
    expect(run((x) => checkPledgepackVersion({ rootDir: root }, x, '0.4.2', '0.5.0'))[0]).toMatchObject({ level: 'error', message: expect.stringContaining('pledgepack@0.4.2 is below') });
    expect(run((x) => checkPledgepackVersion({ rootDir: root }, x, null, '0.5.0'))[0].level).toBe('warning');
    expect(run((x) => checkPledgepackVersion({ rootDir: root }, x, '0.6.1', '0.5.0'))[0].level).toBe('ok');
    expect(run((x) => checkPledgepackVersion({ rootDir: root, bundler: 'vite' }, x, null))[0].level).toBe('info');
  });

  it('reads the installed version from node_modules', () => {
    const root = tmp();
    mkdirSync(join(root, 'node_modules', 'pledgepack'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'pledgepack', 'package.json'), JSON.stringify({ version: '0.1.0' }));
    expect(run((x) => checkPledgepackVersion({ rootDir: root }, x))[0].level).toBe('error');
  });
});

describe('goal 89: shared rate-limit store in production', () => {
  it('per-process store: info in dev, error in production (goal 77), warning when allowed for one instance', () => {
    expect(run((x) => checkRateLimitStore({}, x, { env: {} }))[0].level).toBe('info');
    expect(run((x) => checkRateLimitStore({}, x, { production: true, env: {} }))[0].level).toBe('error');
    expect(run((x) => checkRateLimitStore({ rateLimit: { allowPerProcessStore: true } } as never, x, { production: true, env: {} }))[0].level).toBe('warning');
    expect(run((x) => checkRateLimitStore({ security: 'strict' }, x, { env: { NODE_ENV: 'production' } }))[0].level).toBe('error');
  });

  it('a shared store is ok', () => {
    const store = { shared: true, hit: () => ({ allowed: true, remaining: 1, retryAfterMs: 0 }) };
    expect(run((x) => checkRateLimitStore({ rateLimit: { store } } as never, x, { production: true, env: {} }))[0].level).toBe('ok');
  });
});

describe('goal 89: checkVisionPosture runs every check', () => {
  it('covers all six categories', () => {
    const root = tmp();
    const d = run((x) => checkVisionPosture({ rootDir: root, appDir: 'app' } as PledgeConfig, x, { production: true }));
    expect(new Set(d.map((x) => x.category))).toEqual(new Set(['Capabilities', 'Secrets', 'CSP & opt-outs', 'Sessions', 'PledgePack', 'Rate limiting']));
  });
});
