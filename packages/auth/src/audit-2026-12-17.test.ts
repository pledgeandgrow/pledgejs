import { describe, expect, it } from 'vitest';
import {
  SessionManager,
  InMemorySecurityStore,
  checkStepUp,
  markStepUp,
  hashPassword,
  verifyPassword,
  TotpReplayGuard,
  generateTOTPSecret,
  generateTOTPCode,
  type StepUpSession,
} from './index';

const SECRET = 'x'.repeat(40);
const cookieValue = (c: string) => c.split(';')[0].split('=').slice(1).join('=');

/** Security fixes from the 2026-12-17 bug audit. */
describe('audit 2026-12-17: sessions', () => {
  it('regenerateSessionAsync mints a fresh jti, so the revoked token stays dead', async () => {
    const sessions = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const pre = await sessions.issueSession({ userId: 'u1' });
    const data = (await sessions.verifySessionAsync(pre))!;
    expect(data.jti).toBeTruthy();
    const fresh = cookieValue(await sessions.regenerateSessionAsync(pre, { ...data, role: 'admin' }));
    expect(await sessions.verifySessionAsync(pre)).toBeNull();
    const after = await sessions.verifySessionAsync(fresh);
    expect(after?.role).toBe('admin');
    expect(after?.jti).not.toBe(data.jti);
  });

  it('encrypted sessions refuse a truncated GCM tag', async () => {
    const sessions = new SessionManager({ secret: SECRET, encrypt: true });
    const token = sessions.createSession({ userId: 'u1' });
    expect(sessions.verifySession(token)?.userId).toBe('u1');
    const [p, iv, tag, ct] = token.split('.');
    const short = Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url');
    expect(sessions.verifySession([p, iv, short, ct].join('.'))).toBeNull();
  });
});

describe('audit 2026-12-17: step-up', () => {
  it('markStepUp records only the method just used', () => {
    const now = Date.now();
    const s: StepUpSession = { userId: 'u1', authAt: now - 3_600_000, amr: ['pwd', 'totp'] };
    const pwdOnly = markStepUp(s, 'pwd', now);
    expect(pwdOnly.amr).toEqual(['pwd']);
    expect(checkStepUp(pwdOnly, { now: () => now }).ok).toBe(false);
    expect(checkStepUp(markStepUp(s, 'totp', now), { now: () => now }).ok).toBe(true);
    expect(markStepUp(s, ['pwd', 'webauthn'], now).amr).toEqual(['pwd', 'webauthn']);
  });
});

describe('audit 2026-12-17: passwords', () => {
  it('a corrupt stored hash never verifies', async () => {
    const good = await hashPassword('hunter2-correct');
    expect(await verifyPassword('hunter2-correct', good)).toBe(true);
    const parts = good.split('$');
    for (const bad of ['z', '', 'abc', 'ab'.repeat(8 - 1)]) {
      const stored = [...parts.slice(0, 5), bad].join('$');
      expect(await verifyPassword('anything', stored), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('audit 2026-12-17: TOTP replay', () => {
  it('two concurrent uses of the same code: only one passes', async () => {
    const guard = new TotpReplayGuard();
    const secret = generateTOTPSecret();
    const now = Date.now();
    const code = generateTOTPCode(secret, now);
    const results = await Promise.all([guard.verify(secret, code, now), guard.verify(secret, code, now)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
