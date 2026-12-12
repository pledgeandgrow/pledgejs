/**
 * CONTRACT §9: fixtures/contract-app has one variant per diagnostic code
 * (plus `ok`), each with a well-formed expectation, and pledgejs's policy
 * writer produces a valid policy for every variant. The binary-level run is
 * scripts/contract-e2e.mjs (CI: contract.yml).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DIAGNOSTIC_CODES } from './diagnostics';
import { createBuildPolicy, validateBuildPolicy } from './policy';

const root = join(__dirname, '..', '..', '..', 'fixtures', 'contract-app');

describe('CONTRACT §9: contract-app fixtures', () => {
  const variants = readdirSync(join(root, 'variants')).sort();

  it('covers every §4 / CONTRACT-V3 §3 code exactly once, plus ok', () => {
    const v3 = readdirSync(join(root, 'v3')).filter((v) => existsSync(join(root, 'v3', v, 'expected.json')));
    const codes = [
      ...variants.flatMap((v) => JSON.parse(readFileSync(join(root, 'variants', v, 'expected.json'), 'utf-8')).codes as string[]),
      ...v3.flatMap((v) => JSON.parse(readFileSync(join(root, 'v3', v, 'expected.json'), 'utf-8')).codes as string[]),
    ];
    // PP-BUD-001 has a v1 (raw) and a v3 (brotli) variant; PP-BND-001 has a
    // v1 (`*.server.ts`) and a v3 (`import 'pledgestack/server-only'` marker,
    // SECURITY-100 #16) variant. PP-INT-001 is defined by CONTRACT-V3 but not
    // produced yet (CONTRACT-NOTES handoff 1).
    const want = [...Object.keys(DIAGNOSTIC_CODES).filter((c) => c !== 'PP-INT-001'), 'PP-BUD-001', 'PP-BND-001'];
    expect(codes.sort()).toEqual(want.sort());
    expect(variants).toContain('ok');
  });

  it.each(variants)('%s: expectation is well-formed and its policy validates', (v) => {
    const e = JSON.parse(readFileSync(join(root, 'variants', v, 'expected.json'), 'utf-8'));
    expect([0, 3]).toContain(e.exitCode);
    expect(e.exitCode === 0).toBe(e.codes.length === 0);
    if (e.rawPolicy) {
      expect(validateBuildPolicy(e.rawPolicy)).not.toEqual([]);
    } else {
      const p = createBuildPolicy({ rootDir: tmpdir(), appDir: 'app', security: 'strict', ...(e.config ?? {}) }, { routeCapabilities: {} });
      expect(validateBuildPolicy(p)).toEqual([]);
    }
  });

  it('the script exists and is wired into CI', () => {
    expect(existsSync(join(root, '..', '..', 'scripts', 'contract-e2e.mjs'))).toBe(true);
    const ci = readFileSync(join(root, '..', '..', '.github', 'workflows', 'contract.yml'), 'utf-8');
    expect(ci).toContain('contract-e2e.mjs');
  });
});
