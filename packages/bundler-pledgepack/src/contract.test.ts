/**
 * CONTRACT v2 §2–§5 and §9: pledgejs's parsers against pledgepack's golden
 * files (copied read-only from pledgepack/tests/fixtures/contract/ into
 * test/fixtures/contract/), plus the policy writer and the exit-code-3 path.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILD_POLICY_REL_PATH,
  contractArgs,
  createBuildPolicy,
  isValidCapability,
  readDeclaredCapabilities,
  validateBuildPolicy,
  writeBuildPolicy,
} from './policy';
import {
  DIAGNOSTIC_CODES,
  PledgepackDiagnosticsError,
  formatDiagnostics,
  parseDiagnostics,
  readDiagnostics,
} from './diagnostics';
import { manifestCapabilities, manifestCspSources, validateRouteManifest, type ManifestV2 } from './manifest';
import { runPledgepack } from './binary-resolver';

const golden = (name: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, '..', 'test', 'fixtures', 'contract', name), 'utf-8'));

describe('CONTRACT §3: build policy', () => {
  it('accepts the golden build-policy.json', () => {
    expect(validateBuildPolicy(golden('build-policy.json'))).toEqual([]);
  });

  it('writes a policy with exactly the golden top-level keys and value types', () => {
    const g = golden('build-policy.json') as Record<string, unknown>;
    const p = createBuildPolicy({ rootDir: tmpdir(), appDir: 'app', security: 'strict' }, { routeCapabilities: {} }) as unknown as Record<string, unknown>;
    expect(Object.keys(p).sort()).toEqual(Object.keys(g).sort());
    for (const k of Object.keys(g)) expect(typeof p[k]).toBe(typeof g[k]);
    expect(p.mode).toBe('strict');
    expect(p.framework).toBe('pledgestack');
    expect(p.sri).toBe('sha384');
    expect(validateBuildPolicy(p)).toEqual([]);
  });

  it('lists the contract secret and server-only markers', () => {
    const p = createBuildPolicy({ rootDir: tmpdir(), appDir: 'app' }, { routeCapabilities: {} });
    for (const m of ['server-only', '@pledgestack/server', '@pledgestack/auth', '@pledgestack/secret', 'pledgestack/secret']) {
      expect(p.server_only.markers).toContain(m);
    }
    expect(p.secrets.markers).toEqual(['pledgestack/secret', '@pledgestack/secret']);
    expect(p.secrets.public_env_prefix).toBe('PUBLIC_');
  });

  it('standard mode grants app code db/env/net only; strict grants nothing; packages get nothing', () => {
    const std = createBuildPolicy({ rootDir: tmpdir(), appDir: 'app' }, { routeCapabilities: {} });
    expect(std.mode).toBe('standard');
    expect(std.capabilities.default_app).toEqual(['db', 'env', 'net']);
    expect(std.capabilities.default_package).toEqual([]);
    const strict = createBuildPolicy({ rootDir: tmpdir(), appDir: 'app', security: 'strict' }, { routeCapabilities: {} });
    expect(strict.capabilities.default_app).toEqual([]);
  });

  it('dev policies list the HMR Trusted Types policy, production ones do not', () => {
    const cfg = { rootDir: tmpdir(), appDir: 'app' };
    expect(createBuildPolicy(cfg, { dev: true, routeCapabilities: {} }).csp.trusted_types_policies).toEqual(['pledge', 'pledge#hmr']);
    expect(createBuildPolicy(cfg, { routeCapabilities: {} }).csp.trusted_types_policies).toEqual(['pledge']);
  });

  it('rejects unknown schema_version, unknown keys and prototype keys (same rules as pledgepack)', () => {
    const g = golden('build-policy.json') as Record<string, unknown>;
    expect(validateBuildPolicy({ ...g, schema_version: 2 })).not.toEqual([]);
    expect(validateBuildPolicy({ ...g, extra: true })).not.toEqual([]);
    expect(validateBuildPolicy(JSON.parse('{"schema_version":1,"capabilities":{"modules":{"__proto__":["fs"]}}}'))).not.toEqual([]);
    expect(validateBuildPolicy(JSON.parse('{"schema_version":1,"constructor":{}}'))).not.toEqual([]);
  });

  it('writes .pledge/build-policy.json and passes --framework pledgestack --policy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-policy-'));
    try {
      const path = writeBuildPolicy(dir, createBuildPolicy({ rootDir: dir, appDir: 'app' }));
      expect(path).toBe(join(dir, BUILD_POLICY_REL_PATH));
      expect(validateBuildPolicy(JSON.parse(readFileSync(path, 'utf-8')))).toEqual([]);
      expect(contractArgs(path)).toEqual(['--framework', 'pledgestack', '--policy', path]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ROADMAP goal 44: capability declarations', () => {
  it('validates the contract vocabulary', () => {
    for (const ok of ['fs', 'fs:read', 'fs:read:./uploads', 'fs:write:./uploads', 'net', 'net:api.stripe.com', 'net:localhost:5432', 'process', 'env', 'eval', 'db']) {
      expect(isValidCapability(ok)).toBe(true);
    }
    for (const bad of ['', 'disk', 'fs:exec', 'net:evil host', 'db:write', 'env:X', 'net:a\nb', 42]) {
      expect(isValidCapability(bad)).toBe(false);
    }
  });

  it('reads a static `export const capabilities` and maps route files into the policy', () => {
    expect(readDeclaredCapabilities(`export const capabilities = ['net:api.stripe.com', "db"] as const;`)).toEqual(['db', 'net:api.stripe.com']);
    expect(readDeclaredCapabilities('export default function Page() {}')).toBeNull();
    expect(() => readDeclaredCapabilities('export const capabilities = makeCaps();')).toThrow(/literal array/);
    expect(() => readDeclaredCapabilities(`export const capabilities = ['disk'];`)).toThrow(/unknown capability/);

    const dir = mkdtempSync(join(tmpdir(), 'pledge-caps-'));
    try {
      mkdirSync(join(dir, 'app', 'orders'), { recursive: true });
      writeFileSync(join(dir, 'app', 'orders', 'page.ts'), `export const capabilities = ['db', 'net:api.stripe.com'];\nexport default () => null;\n`);
      const p = createBuildPolicy({ rootDir: dir, appDir: 'app', capabilities: { modules: { 'lib/**': ['fs:read'] } } });
      expect(p.capabilities.modules['app/orders/page.ts']).toEqual(['db', 'net:api.stripe.com']);
      expect(p.capabilities.modules['lib/**']).toEqual(['fs:read']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CONTRACT §4: diagnostics', () => {
  it('parses the golden diagnostics.json', () => {
    const d = parseDiagnostics(golden('diagnostics.json'));
    expect(d.diagnostics).toHaveLength(1);
    expect(d.diagnostics[0]).toMatchObject({ code: 'PP-CAP-001', severity: 'error', capability: 'fs', route: '/orders' });
    expect(d.diagnostics[0].import_chain).toEqual(['app/orders/page.ts', 'lib/report.ts', 'node:fs']);
  });

  it('knows every contract code', () => {
    expect(Object.keys(DIAGNOSTIC_CODES).sort()).toEqual(
      ['PP-BND-001', 'PP-BND-002', 'PP-BUD-001', 'PP-CAP-001', 'PP-CSP-001', 'PP-ENT-001', 'PP-INT-001', 'PP-POL-001', 'PP-SEC-001', 'PP-SEC-002', 'PP-SEC-003'],
    );
  });

  it('renders code, location, import chain and a fix hint for the CLI', () => {
    const out = formatDiagnostics(parseDiagnostics(golden('diagnostics.json')));
    expect(out).toContain('PP-CAP-001');
    expect(out).toContain('app/orders/page.ts → lib/report.ts → node:fs');
    expect(out).toContain('route /orders');
    expect(out).toContain('fix:');
    expect(out).toContain('1 error(s), 0 warning(s)');
  });

  it('strips terminal control sequences from graph-derived text', () => {
    const out = formatDiagnostics({ schema_version: 1, diagnostics: [{ code: 'PP-CAP-001', severity: 'error', message: 'x\x1b[2Jy', module: 'a\x07b' }] });
    expect(out).not.toContain('\x1b[2J');
    expect(out).not.toContain('\x07');
  });

  it('rejects malformed diagnostics', () => {
    expect(() => parseDiagnostics({ schema_version: 3, diagnostics: [] })).toThrow();
    expect(() => parseDiagnostics({ schema_version: 1, diagnostics: [{ code: 'nope', severity: 'error', message: '' }] })).toThrow();
    expect(() => parseDiagnostics({ schema_version: 1, diagnostics: [{ code: 'PP-CAP-001', severity: 'fatal', message: '' }] })).toThrow();
  });

  describe('exit code 3', () => {
    const saved = process.env.PLEDGEPACK_BINARY;
    afterEach(() => {
      if (saved === undefined) delete process.env.PLEDGEPACK_BINARY;
      else process.env.PLEDGEPACK_BINARY = saved;
    });

    it('turns exit code 3 into a PledgepackDiagnosticsError carrying the diagnostics file', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pledge-diag-'));
      try {
        mkdirSync(join(dir, '.pledge'));
        writeFileSync(join(dir, '.pledge', 'build-diagnostics.json'), JSON.stringify(golden('diagnostics.json')));
        // The node binary stands in for pledgepack: `node -e "process.exit(3)"`.
        process.env.PLEDGEPACK_BINARY = process.execPath;
        const err = await runPledgepack(['-e', 'process.exit(3)'], { cwd: dir }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PledgepackDiagnosticsError);
        expect((err as PledgepackDiagnosticsError).exitCode).toBe(3);
        expect((err as PledgepackDiagnosticsError).diagnostics.diagnostics[0].code).toBe('PP-CAP-001');
        expect(readDiagnostics(dir)?.diagnostics).toHaveLength(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('other non-zero exits stay plain errors', async () => {
      process.env.PLEDGEPACK_BINARY = process.execPath;
      const err = await runPledgepack(['-e', 'process.exit(1)']).catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(PledgepackDiagnosticsError);
      expect(String(err)).toContain('exited with code 1');
    });

    // Windows has no signals: the process ends with a code there.
    it.skipIf(process.platform === 'win32')('names the signal that stopped the bundler', async () => {
      process.env.PLEDGEPACK_BINARY = process.execPath;
      const err = await runPledgepack(['-e', "process.kill(process.pid, 'SIGKILL'); setTimeout(() => {}, 5000)"]).catch((e: unknown) => e);
      expect(String(err)).toContain('stopped by SIGKILL: the system probably ran out of memory');
    });
  });
});

describe('CONTRACT §5: route manifest v2', () => {
  it('validates the golden manifest-v2.json strictly', () => {
    const v = validateRouteManifest(golden('manifest-v2.json'), { strict: true });
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it('exposes CSP hash sources and route capabilities', () => {
    const m = golden('manifest-v2.json') as ManifestV2;
    expect(manifestCspSources(m)).toEqual({
      scriptHashes: [],
      styleHashes: ["'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='"],
    });
    expect(manifestCapabilities(m)).toEqual(['db', 'net:api.stripe.com']);
  });

  it('rejects tampered v2 fields: escaping asset path, bad SRI, missing csp, bad capability', () => {
    const base = () => structuredClone(golden('manifest-v2.json')) as ManifestV2;
    const a = base(); a.routes[0].client_assets[0].file = '../../etc/passwd';
    const b = base(); b.routes[0].client_assets[0].integrity = 'md5-abc';
    const c = base() as Record<string, unknown>; delete c.csp;
    const d = base(); d.routes[0].capabilities = ['root'];
    const e = base(); e.csp.script_hashes = ["'unsafe-inline'"];
    for (const bad of [a, b, c, d, e]) expect(validateRouteManifest(bad, { strict: true }).ok).toBe(false);
  });

  it('refuses a v1 manifest in strict mode (pledgejs requires v2)', () => {
    const v1 = { ...(golden('manifest-v2.json') as object), schema_version: 1 };
    expect(validateRouteManifest(v1, { strict: true }).ok).toBe(false);
  });
});
