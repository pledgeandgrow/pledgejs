import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.doUnmock('node:crypto'); vi.resetModules(); });

/** 2026-12-17 audit: backup codes used `byte % 36`, biasing the first 4 characters. */
describe('generateBackupCodes rejection sampling', () => {
  it('discards bytes >= 252 instead of wrapping them onto A-D', async () => {
    vi.doMock('node:crypto', async (orig) => {
      const real = await orig<typeof import('node:crypto')>();
      let call = 0;
      // First draw: all bytes in the biased range; later draws: byte 1 ('B').
      return { ...real, randomBytes: (n: number) => Buffer.alloc(n, call++ === 0 ? 252 : 1) };
    });
    const { generateBackupCodes } = await import('./totp');
    expect(generateBackupCodes(1, 8)).toEqual(['BBBBBBBB']);
  });

  it('codes have the requested length and alphabet', async () => {
    const { generateBackupCodes } = await import('./totp');
    for (const code of generateBackupCodes(20, 10)) expect(code).toMatch(/^[A-Z0-9]{10}$/);
  });
});
