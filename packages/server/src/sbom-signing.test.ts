import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSBOM, writeSBOM, signSbomEd25519, verifySbomEd25519, buildTimestamp } from './supply-chain';

function app(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pledge-sbom-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { zeta: '1', alpha: '1' } }));
  for (const n of ['zeta', 'alpha']) {
    mkdirSync(join(dir, 'node_modules', n), { recursive: true });
    writeFileSync(join(dir, 'node_modules', n, 'package.json'), JSON.stringify({ name: n, version: '1.2.3' }));
  }
  return dir;
}

describe('ROADMAP goal 55: signed, reproducible SBOM', () => {
  it('is byte-identical across builds with SOURCE_DATE_EPOCH and carries no absolute path', () => {
    const dir = app();
    const prev = process.env.SOURCE_DATE_EPOCH;
    process.env.SOURCE_DATE_EPOCH = '1700000000';
    try {
      const a = JSON.stringify(generateSBOM(dir));
      const b = JSON.stringify(generateSBOM(dir));
      expect(a).toBe(b);
      expect(a).not.toContain(dir);
      expect(a).not.toContain(dir.replace(/\\/g, '\\\\'));
      expect(JSON.parse(a).metadata.timestamp).toBe('2023-11-14T22:13:20.000Z');
      expect(buildTimestamp({ SOURCE_DATE_EPOCH: '0' })).toBe('1970-01-01T00:00:00.000Z');
    } finally {
      if (prev === undefined) delete process.env.SOURCE_DATE_EPOCH;
      else process.env.SOURCE_DATE_EPOCH = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('signs with Ed25519 and detects tampering or a wrong key', () => {
    const dir = app();
    try {
      const path = writeSBOM(dir, join(dir, 'out'));
      expect(signSbomEd25519(path, undefined)).toBeNull();
      const signed = signSbomEd25519(path, 'test-seed-not-a-real-secret')!;
      expect(signed.publicKey).toMatch(/^[0-9a-f]{64}$/);
      expect(verifySbomEd25519(path, signed.publicKey)).toBe(true);
      expect(verifySbomEd25519(path, 'ab'.repeat(32))).toBe(false);
      writeFileSync(path, readFileSync(path, 'utf-8') + ' ');
      expect(verifySbomEd25519(path, signed.publicKey)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
