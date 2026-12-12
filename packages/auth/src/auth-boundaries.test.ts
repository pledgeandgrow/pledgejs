/**
 * ROADMAP-2 goal 192: boundary tests for auth and session code, written
 * from the survivors of `node scripts/mutation-check.mjs` — each test fails
 * on a specific mutant (a flipped comparison or boolean) that the existing
 * suites let through.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PledgeRequest } from 'pledgestack-shared';
import { createCsrfMiddleware, csrfCookie, csrfProtection, validateCsrfToken } from './csrf';
import { GLOBAL_SESSION_EPOCH_KEY, revokeAllSessions, SessionManager } from './index';
import { validateRedirect } from './open-redirect';
import { InMemorySecurityStore } from './security-store';
import { checkStepUp } from './step-up';

const SECRET = 'boundary-test-secret-0123456789abcdef-xyz';

function req(method: string, cookies: Record<string, string> = {}, headers: Record<string, string> = {}): PledgeRequest {
  return { method, cookies, headers, url: '/x', params: {}, searchParams: new URLSearchParams() } as unknown as PledgeRequest;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('CSRF boundaries', () => {
  it('the cookie is Secure only in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(csrfCookie('t')).toContain('; Secure');
    vi.stubEnv('NODE_ENV', 'development');
    expect(csrfCookie('t')).not.toContain('Secure');
  });

  it('tokens of equal length but different byte length are refused, not thrown', () => {
    expect(validateCsrfToken('é', 'a')).toBe(false);
    expect(validateCsrfToken('same', 'same')).toBe(true);
  });

  it('safe methods pass without tokens; every other method needs them', () => {
    for (const m of ['GET', 'HEAD', 'OPTIONS', 'get']) expect(csrfProtection(req(m)), m).toBe(true);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(csrfProtection(req(m)), m).toBe(false);
  });

  it('the middleware throws a 403 Response on failure and returns true on success', async () => {
    const mw = createCsrfMiddleware({ checkOrigin: false });
    let thrown: unknown;
    try {
      mw(req('POST'));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(403);
    expect(await (thrown as Response).json()).toEqual({ error: 'CSRF token validation failed' });
    expect(mw(req('POST', { __pledge_csrf: 'tok' }, { 'x-pledge-csrf': 'tok' }))).toBe(true);
  });
});

describe('open redirect boundaries', () => {
  it('a bare relative path is made absolute; an unparsable value with a scheme separator is refused', () => {
    expect(validateRedirect('dashboard')).toBe('/dashboard');
    expect(validateRedirect('1http://evil.example')).toBeNull();
  });

  it('a same-origin absolute URL needs an origin to compare with', () => {
    expect(validateRedirect('https://app.example/x', { origin: 'https://app.example' })).toBe('https://app.example/x');
    expect(validateRedirect('https://app.example/x', { allowSameOrigin: false, origin: 'https://app.example' })).toBeNull();
    expect(validateRedirect('https://app.example/x', { allowSameOrigin: true })).toBeNull();
  });
});

describe('step-up boundaries', () => {
  const now = 1_000_000_000;
  it('a session without amr (or without authAt) has never stepped up', () => {
    expect(checkStepUp({ authAt: now } as never, { now: () => now })).toMatchObject({ ok: false, reason: 'never' });
    expect(checkStepUp({ amr: ['totp'] }, { now: () => now })).toMatchObject({ ok: false, reason: 'never' });
  });

  it('exactly maxAge old is still fresh; exactly 60 s in the future (clock skew) is accepted', () => {
    expect(checkStepUp({ authAt: now - 300_000, amr: ['totp'] }, { now: () => now })).toEqual({ ok: true });
    expect(checkStepUp({ authAt: now - 300_001, amr: ['totp'] }, { now: () => now })).toMatchObject({ reason: 'stale' });
    expect(checkStepUp({ authAt: now + 60_000, amr: ['totp'] }, { now: () => now })).toEqual({ ok: true });
    expect(checkStepUp({ authAt: now + 60_001, amr: ['totp'] }, { now: () => now })).toMatchObject({ reason: 'stale' });
  });
});

describe('session boundaries', () => {
  it('a session is valid up to and including its expiry millisecond', () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const s = new SessionManager({ secret: SECRET, ttl: 10 });
    const token = s.createSession({ userId: 'u' });
    vi.setSystemTime(5_000_000 + 10_000);
    expect(s.verifySession(token)?.userId).toBe('u');
    vi.setSystemTime(5_000_000 + 10_001);
    expect(s.verifySession(token)).toBeNull();
  });

  it('a jti is added only when there is a store, and a given jti is kept', () => {
    const stateless = new SessionManager({ secret: SECRET });
    expect(stateless.verifySession(stateless.createSession({ userId: 'u' }))?.jti).toBeUndefined();
    const stored = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    expect(stored.verifySession(stored.createSession({ userId: 'u' }))?.jti).toMatch(/.+/);
    expect(stored.verifySession(stored.createSession({ userId: 'u', jti: 'given' }))?.jti).toBe('given');
  });

  it('revoke-all kills sessions issued at or before the epoch, and only those', async () => {
    vi.useFakeTimers({ now: 7_000_000 });
    const store = new InMemorySecurityStore();
    const s = new SessionManager({ secret: SECRET, store });
    const before = await s.issueSession({ userId: 'a' });
    const sameMs = await s.issueSession({ userId: 'b' });
    expect(await s.verifySessionAsync(before)).not.toBeNull();
    await revokeAllSessions(store, 3600, 7_000_000);
    expect(await store.get(GLOBAL_SESSION_EPOCH_KEY)).toBe('7000000');
    expect(await s.verifySessionAsync(before)).toBeNull();
    expect(await s.verifySessionAsync(sameMs)).toBeNull();
    vi.setSystemTime(7_000_001);
    const after = await s.issueSession({ userId: 'c' });
    expect((await s.verifySessionAsync(after))?.userId).toBe('c');
  });

  it("a permission change kills the user's sessions issued in the same millisecond", async () => {
    vi.useFakeTimers({ now: 9_000_000 });
    const store = new InMemorySecurityStore();
    const s = new SessionManager({ secret: SECRET, store });
    const same = await s.issueSession({ userId: 'u' });
    const other = await s.issueSession({ userId: 'v' });
    await s.onPermissionsChanged('u');
    expect(await s.verifySessionAsync(same)).toBeNull();
    expect((await s.verifySessionAsync(other))?.userId).toBe('v');
    vi.setSystemTime(9_000_001);
    const fresh = await s.issueSession({ userId: 'u' });
    expect((await s.verifySessionAsync(fresh))?.userId).toBe('u');
  });

  it('getSession / getSessionAsync read the cookie and return null without one', async () => {
    const s = new SessionManager({ secret: SECRET, cookie: { secure: false } });
    const token = s.createSession({ userId: 'u' });
    expect(s.getSession(req('GET', { __pledge_session: token }))?.userId).toBe('u');
    expect((await s.getSessionAsync(req('GET', { __pledge_session: token })))?.userId).toBe('u');
    expect(s.getSession(req('GET'))).toBeNull();
    expect(await s.getSessionAsync(req('GET'))).toBeNull();
  });

  it('revokeSession on a token that does not verify reports false', async () => {
    const s = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    expect(await s.revokeSession('not.a.token')).toBe(false);
    const token = await s.issueSession({ userId: 'u' });
    expect(await s.revokeSession(token)).toBe(true);
  });

  it('an encrypted token is refused by a manager with encryption off, even with the same secret', () => {
    const enc = new SessionManager({ secret: SECRET, encrypt: true });
    const plain = new SessionManager({ secret: SECRET });
    const token = enc.createSession({ userId: 'u' });
    expect(enc.verifySession(token)?.userId).toBe('u');
    expect(plain.verifySession(token)).toBeNull();
  });
});
