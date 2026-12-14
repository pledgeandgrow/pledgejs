import { describe, expect, it } from 'vitest';
import { generateTOTPCode, TotpReplayGuard } from './totp';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const STEP = 30_000;

describe('TotpReplayGuard', () => {
  it('accepts a code once', async () => {
    const guard = new TotpReplayGuard();
    const t = 1_700_000_000_000;
    const code = generateTOTPCode(SECRET, t);
    expect(await guard.verify(SECRET, code, t)).toBe(true);
    expect(await guard.verify(SECRET, code, t + 1000)).toBe(false);
  });

  it('refuses an older code after a newer one was used (RFC 6238 §5.2)', async () => {
    const guard = new TotpReplayGuard();
    const t = 1_700_000_010_000;
    const older = generateTOTPCode(SECRET, t - STEP); // still inside the ±1 window
    const current = generateTOTPCode(SECRET, t);
    expect(older).not.toBe(current);
    expect(await guard.verify(SECRET, current, t)).toBe(true);
    expect(await guard.verify(SECRET, older, t)).toBe(false);
  });

  it('still accepts the next step after a code from the previous step', async () => {
    const guard = new TotpReplayGuard();
    const t = 1_700_000_020_000;
    expect(await guard.verify(SECRET, generateTOTPCode(SECRET, t - STEP), t)).toBe(true);
    expect(await guard.verify(SECRET, generateTOTPCode(SECRET, t), t)).toBe(true);
    expect(await guard.verify(SECRET, generateTOTPCode(SECRET, t + STEP), t + STEP)).toBe(true);
  });

  it('refuses codes outside the window', async () => {
    const guard = new TotpReplayGuard();
    const t = 1_700_000_030_000;
    expect(await guard.verify(SECRET, generateTOTPCode(SECRET, t - 3 * STEP), t)).toBe(false);
  });
});
