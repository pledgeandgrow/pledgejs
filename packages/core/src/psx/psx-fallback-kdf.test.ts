import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { pbkdf2Sync } from 'node:crypto';

/**
 * SECURITY-100 J-92 — the terminal PBKDF2 fallback in integrations-fallback
 * meets the primary KDF contract: 600k iterations recorded in the hash,
 * constant-time compare, legacy 3-field hashes still verify, and the
 * argon2 → PBKDF2 downgrade warns (once).
 */

// Force the last-resort path: neither argon2 nor bcryptjs is loadable.
vi.mock('argon2', () => {
  throw new Error('argon2 unavailable (test)');
});
vi.mock('bcryptjs', () => {
  throw new Error('bcryptjs unavailable (test)');
});

describe('SECURITY-100 #92: JS-fallback PBKDF2 parity', () => {
  it('hashes with 600k iterations in the self-describing pbkdf2 format and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { AuthFallback } = await import('./integrations-fallback');
    const auth = new AuthFallback();
    const hash = await auth.hashPassword('correct horse');
    const parts = hash.split('$');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('pbkdf2');
    expect(parts[1]).toBe('600000');
    expect(parts[2]).toMatch(/^[0-9a-f]{32}$/);
    const expected = pbkdf2Sync('correct horse', Buffer.from(parts[2]!, 'hex'), 600_000, 32, 'sha256').toString('hex');
    expect(parts[3]).toBe(expected);
    expect(warn).toHaveBeenCalledTimes(1);

    expect(await auth.verifyPassword('correct horse', hash)).toBe(true);
    expect(await auth.verifyPassword('wrong horse', hash)).toBe(false);

    // Warn-once: a second fallback hash stays quiet.
    warn.mockClear();
    await auth.hashPassword('again');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('still verifies legacy 3-field (100k) hashes', async () => {
    const { AuthFallback } = await import('./integrations-fallback');
    const salt = Buffer.alloc(16, 7);
    const digest = pbkdf2Sync('pw', salt, 100_000, 32, 'sha256').toString('hex');
    const legacy = ['pbkdf2', salt.toString('hex'), digest].join('$');
    const auth = new AuthFallback();
    expect(await auth.verifyPassword('pw', legacy)).toBe(true);
    expect(await auth.verifyPassword('px', legacy)).toBe(false);
  });

  it('rejects malformed hashes and truncated digests without throwing', async () => {
    const { AuthFallback } = await import('./integrations-fallback');
    const auth = new AuthFallback();
    expect(await auth.verifyPassword('pw', ['pbkdf2', 'abc', '00', '00'].join('$'))).toBe(false);
    expect(await auth.verifyPassword('pw', ['pbkdf2', '0', '00', '00'].join('$'))).toBe(false);
    expect(await auth.verifyPassword('pw', ['pbkdf2', '1000', '00', 'abcdef'].join('$'))).toBe(false);
  });

  it('compares digests with timingSafeEqual, never ===', () => {
    const src = readFileSync(new URL('./integrations-fallback.ts', import.meta.url), 'utf-8');
    const start = src.indexOf('async verifyPassword');
    const verify = src.slice(start, src.indexOf("import('argon2')", start));
    expect(verify).toMatch(/timingSafeEqual\(derived, expected\)/);
    expect(verify).not.toMatch(/===\s*expectedHex|toString\([^)]*\)\s*===/);
  });
});
