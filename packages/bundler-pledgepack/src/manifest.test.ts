import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import {
  isSafeManifestFile,
  validateRouteManifest,
  validateManifestFile,
  resolveContained,
  canonicalJson,
  EXPECTED_MANIFEST_SCHEMA_VERSION,
  MANIFEST_TRUSTED_KEYS_ENV,
} from './manifest';

describe('isSafeManifestFile (PJ-73)', () => {
  it('accepts ordinary relative paths', () => {
    for (const f of ['app/page.tsx', 'api/handler.ts', 'a\\b\\c.ts']) {
      expect(isSafeManifestFile(f)).toBe(true);
    }
  });
  it('rejects traversal, absolute paths and drive letters', () => {
    for (const f of ['../x', 'a/../b', '/etc/passwd', '//evil/share', 'C:\\x', '\\\\host\\s', '', '..']) {
      expect(isSafeManifestFile(f)).toBe(false);
    }
  });
  it('rejects non-strings and control chars', () => {
    for (const f of [null, 42, {}, ['x'], 'a\x00b', 'a\nb']) {
      expect(isSafeManifestFile(f)).toBe(false);
    }
  });
});

/** The v2-only fields (CONTRACT §5), valid. */
const V2_FIELDS = {
  pledgepack_version: '0.5.0',
  routes: [{ path: '/', file: 'app/page.tsx', client_assets: [], js_bytes: 0, capabilities: [] }],
  csp: { script_hashes: [], style_hashes: [] },
  build: {
    inputs_hash: 'sha256-n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=',
    reproducible: true,
    policy_hash: 'sha256-LCa0a2j/xo/5m0U8HTBBNBNCLXBkg7+g+YpeiGJm564=',
  },
  capabilities_report: {},
};

describe('validateRouteManifest (PJ-73)', () => {
  const good = {
    ...V2_FIELDS,
    schema_version: EXPECTED_MANIFEST_SCHEMA_VERSION,
    frontend: [{ file: 'app/page.tsx', path: '/' }],
    api: [{ file: 'app/api/x/route.ts', path: '/api/x' }],
    backend: [],
    middleware: [],
    server_entry: null,
    root_layout: 'app/layout.tsx',
  };

  it('accepts a well-formed manifest at the expected version', () => {
    const v = validateRouteManifest(good);
    expect(v.ok).toBe(true);
    expect(v.errors).toEqual([]);
  });

  it('fails closed on malformed structure', () => {
    expect(validateRouteManifest(null).ok).toBe(false);
    expect(validateRouteManifest('x').ok).toBe(false);
    expect(validateRouteManifest({ schema_version: 'one' }).ok).toBe(false);
    expect(validateRouteManifest({ frontend: 'not-array' }).ok).toBe(false);
  });

  it('rejects entries whose file would escape the output dir', () => {
    const v = validateRouteManifest({
      ...good,
      frontend: [{ file: '../../../etc/passwd', path: '/' }],
    });
    expect(v.ok).toBe(false);
    expect(v.errors[0]).toContain('safe relative path');
  });

  it('warns (does not fail) on newer or missing schema_version', () => {
    const newer = validateRouteManifest({ ...good, schema_version: 99 });
    expect(newer.ok).toBe(true);
    expect(newer.warnings[0]).toContain('newer');
  });

  it('strict mode fails closed on a newer schema_version (PJ-72)', () => {
    const strict = validateRouteManifest({ ...good, schema_version: 99 }, { strict: true });
    expect(strict.ok).toBe(false);
    expect(strict.errors[0]).toContain('newer');
    // CONTRACT §1: pledgejs requires manifest v2 — strict refuses v1/missing;
    // runtime (non-strict) resolution only warns.
    const older = validateRouteManifest({ ...good, schema_version: 1 }, { strict: true });
    expect(older.ok).toBe(false);
    expect(older.errors[0]).toContain('older than required');
    expect(validateRouteManifest({ ...good, schema_version: 1 }).ok).toBe(true);
    const missing = validateRouteManifest({ frontend: [], api: [], backend: [] });
    expect(missing.ok).toBe(true);
    expect(missing.warnings.some((w) => w.includes('schema_version'))).toBe(true);
    expect(validateRouteManifest({ frontend: [], api: [], backend: [] }, { strict: true }).ok).toBe(false);
  });

  it('errors when a signature field is malformed', () => {
    const v = validateRouteManifest({ ...good, signature: 'deadbeef' });
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.includes('signature'))).toBe(true);
  });
});

describe('manifest signature verification (PP-10)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubHex = Buffer.from(
    (publicKey.export({ format: 'jwk' }) as { x: string }).x,
    'base64url',
  ).toString('hex');

  const goodDoc = () => ({
    ...structuredClone(V2_FIELDS),
    schema_version: EXPECTED_MANIFEST_SCHEMA_VERSION,
    frontend: [{ path: '/', file: 'app/page.js' }],
    api: [],
    backend: [],
    middleware: [],
  });

  function signDoc(doc: Record<string, unknown>, key = privateKey) {
    const signed = { ...doc };
    const sig = cryptoSign(null, Buffer.from(canonicalJson(signed), 'utf8'), key);
    return { ...signed, signature: sig.toString('hex'), public_key: pubHex };
  }

  let savedEnv: string | undefined;
  beforeEach(() => {
    savedEnv = process.env[MANIFEST_TRUSTED_KEYS_ENV];
    delete process.env[MANIFEST_TRUSTED_KEYS_ENV];
  });
  afterEach(() => {
    if (savedEnv === undefined) delete process.env[MANIFEST_TRUSTED_KEYS_ENV];
    else process.env[MANIFEST_TRUSTED_KEYS_ENV] = savedEnv;
  });

  it('accepts a valid signature (self-signed → warning, not error)', () => {
    const v = validateRouteManifest(signDoc(goodDoc()));
    expect(v.errors).toEqual([]);
    expect(v.warnings.some((w) => w.includes('self-signed'))).toBe(true);
  });

  it('accepts + no warning when the signer is in the trusted set', () => {
    process.env[MANIFEST_TRUSTED_KEYS_ENV] = pubHex;
    const v = validateRouteManifest(signDoc(goodDoc()));
    expect(v.errors).toEqual([]);
    expect(v.warnings.some((w) => w.includes('self-signed'))).toBe(false);
  });

  it('fails closed on a tampered payload even when the key is trusted', () => {
    process.env[MANIFEST_TRUSTED_KEYS_ENV] = pubHex;
    const tampered = signDoc(goodDoc());
    (tampered.frontend as { file: string }[])[0].file = 'app/evil.js';
    const v = validateRouteManifest(tampered);
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.includes('does not verify'))).toBe(true);
  });

  it('refuses a valid signature from an untrusted key', () => {
    process.env[MANIFEST_TRUSTED_KEYS_ENV] = 'ab'.repeat(32); // some other key
    const v = validateRouteManifest(signDoc(goodDoc()));
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.includes('not in'))).toBe(true);
  });

  it('strict + trusted keys configured + unsigned manifest → error', () => {
    process.env[MANIFEST_TRUSTED_KEYS_ENV] = pubHex;
    const v = validateRouteManifest(goodDoc(), { strict: true });
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.includes('unsigned'))).toBe(true);
  });

  it('canonicalJson sorts keys recursively and is stable across orderings', () => {
    const a = canonicalJson({ b: 1, a: { d: 2, c: [3, 4] } });
    const b = canonicalJson({ a: { c: [3, 4], d: 2 }, b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"c":[3,4],"d":2},"b":1}');
  });
});

describe('validateManifestFile + resolveContained (PJ-73)', () => {
  it('reports missing, unreadable-JSON and valid manifests distinctly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-manifest-'));
    try {
      const p = join(dir, 'm.json');
      expect(validateManifestFile(p).ok).toBe(false);

      writeFileSync(p, '{not json');
      const bad = validateManifestFile(p);
      expect(bad.ok).toBe(false);
      expect(bad.errors[0]).toContain('not valid JSON');

      writeFileSync(p, JSON.stringify({ ...V2_FIELDS, schema_version: 2, frontend: [], api: [], backend: [] }));
      const ok = validateManifestFile(p);
      expect(ok.ok).toBe(true);
      expect(ok.manifest).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolveContained confines paths under the base dir', () => {
    const base = join(tmpdir(), 'pledge-contained');
    expect(resolveContained(base, 'app/page.js')).toBeTruthy();
    expect(resolveContained(base, '../escape.js')).toBeNull();
    expect(resolveContained(base, '/abs.js')).toBeNull();
    expect(resolveContained(base, 'a/../../b.js')).toBeNull();
  });
});
