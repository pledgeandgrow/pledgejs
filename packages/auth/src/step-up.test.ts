import { describe, expect, it } from 'vitest';
import { SessionManager, InMemorySecurityStore, checkStepUp, markStepUp, requireStepUp, StepUpRequiredError, type StepUpSession } from './index';

const SECRET = 'x'.repeat(40);

/** ROADMAP-2 goal 141 — step-up authentication for sensitive actions. */
describe('step-up authentication', () => {
  const now = 1_700_000_000_000;
  it('refuses a session with no strong authentication, a stale one, or a weak method', () => {
    expect(checkStepUp(null)).toMatchObject({ ok: false, reason: 'no-session', status: 401, stepUp: true });
    expect(checkStepUp({ userId: 'u1' })).toMatchObject({ ok: false, reason: 'never' });
    expect(checkStepUp({ userId: 'u1', authAt: now, amr: ['pwd'] }, { now: () => now })).toMatchObject({ ok: false, reason: 'weak-method' });
    const stale: StepUpSession = { userId: 'u1', authAt: now - 301_000, amr: ['pwd', 'totp'] };
    expect(checkStepUp(stale, { now: () => now })).toMatchObject({ ok: false, reason: 'stale' });
    expect(() => requireStepUp(stale, { now: () => now })).toThrow(StepUpRequiredError);
  });

  it('accepts a recent passkey or TOTP and honours a custom window', () => {
    expect(checkStepUp({ authAt: now - 10_000, amr: ['webauthn'] }, { now: () => now }).ok).toBe(true);
    expect(checkStepUp({ authAt: now - 10_000, amr: ['pwd', 'totp'] }, { now: () => now }).ok).toBe(true);
    expect(checkStepUp({ authAt: now - 100_000, amr: ['totp'] }, { now: () => now, maxAgeSec: 60 }).ok).toBe(false);
    // A future authAt (clock tampering in a forged payload) is refused.
    expect(checkStepUp({ authAt: now + 3_600_000, amr: ['totp'] }, { now: () => now }).ok).toBe(false);
  });

  it('re-authentication through the session manager clears the step-up requirement', async () => {
    const sessions = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const stale = await sessions.issueSession({ userId: 'u1', authAt: Date.now() - 3_600_000, amr: ['pwd'] });
    const data = (await sessions.verifySessionAsync(stale)) as StepUpSession;
    expect(checkStepUp(data).ok).toBe(false);
    const cookie = await sessions.regenerateSessionAsync(stale, markStepUp(data, 'totp'));
    const fresh = cookie.split(';')[0].split('=').slice(1).join('=');
    expect(await sessions.verifySessionAsync(stale)).toBeNull();
    expect(checkStepUp((await sessions.verifySessionAsync(fresh)) as StepUpSession).ok).toBe(true);
  });
});

/** ROADMAP-2 goal 142 — sessions revoked on permission change. */
describe('onPermissionsChanged', () => {
  it('demoting a user mid-session invalidates every session they hold', async () => {
    const store = new InMemorySecurityStore();
    const sessions = new SessionManager({ secret: SECRET, store });
    const laptop = await sessions.issueSession({ userId: 'u1', role: 'admin' });
    const phone = await sessions.issueSession({ userId: 'u1', role: 'admin' });
    const other = await sessions.issueSession({ userId: 'u2', role: 'admin' });
    expect((await sessions.verifySessionAsync(laptop))?.role).toBe('admin');

    await sessions.onPermissionsChanged('u1');
    expect(await sessions.verifySessionAsync(laptop)).toBeNull();
    expect(await sessions.verifySessionAsync(phone)).toBeNull();
    expect(await sessions.verifySessionAsync(other)).not.toBeNull();

    // Another instance sharing the store cannot resurrect an old session
    // whose record it re-created: the epoch check refuses it.
    const second = new SessionManager({ secret: SECRET, store });
    const oldPayload = sessions.verifySession(laptop)!;
    await store.set(`pledge:session:${oldPayload.jti}`, '1', 60_000);
    expect(await second.verifySessionAsync(laptop)).toBeNull();

    await new Promise((r) => setTimeout(r, 2));
    const relogin = await sessions.issueSession({ userId: 'u1', role: 'member' });
    expect((await sessions.verifySessionAsync(relogin))?.role).toBe('member');
  });

  it('refuses to pretend without a store', async () => {
    await expect(new SessionManager({ secret: SECRET }).onPermissionsChanged('u1')).rejects.toThrow(/store/);
  });
});
