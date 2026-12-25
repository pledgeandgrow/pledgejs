import { describe, expect, it } from 'vitest';
import { InMemorySecurityStore } from 'pledgestack-auth';
import { checkBruteForce, getBruteForceState, recordFailedAttempt, setBruteForceStore } from './safety-net';
import { isAuthPath, SignInGate } from './sign-in-guard';

const tick = (ms = 1) => new Promise<void>((r) => { setTimeout(r, ms); });

/** `n` sign-ins at once; `works` says which are right. Returns how many were tried and refused. */
async function burst(n: number, works: (i: number) => boolean, id: string, gate = new SignInGate()) {
  let tried = 0;
  let most = 0;
  let running = 0;
  const refused = await Promise.all(Array.from({ length: n }, async (_, i) => {
    const r = await gate.enter(id, () => checkBruteForce(id));
    if (!r.leave) return true;
    tried++;
    most = Math.max(most, ++running);
    await tick();
    if (!works(i)) await recordFailedAttempt(id);
    running--;
    r.leave();
    return false;
  }));
  return { tried, most, refused: refused.filter(Boolean).length, left: gate.size };
}

describe('failures at the same moment (goal 518)', () => {
  it('50 at once are 50, and lock', async () => {
    setBruteForceStore(new InMemorySecurityStore());
    await Promise.all(Array.from({ length: 50 }, () => recordFailedAttempt('a')));
    expect((await checkBruteForce('a')).lockedOut).toBe(true);
    expect((await getBruteForceState('a'))?.count).toBe(50);
  });

  it('50 at once are 50 on a slow store that cannot add', async () => {
    const m = new Map<string, string>();
    setBruteForceStore({
      get: async (k) => { await tick(); return m.get(k) ?? null; },
      set: async (k, v) => { await tick(); m.set(k, v); },
      delete: async (k) => { m.delete(k); },
    });
    await Promise.all(Array.from({ length: 50 }, () => recordFailedAttempt('b', { maxAttempts: 51 })));
    expect((await getBruteForceState('b'))?.count).toBe(50);
    expect((await recordFailedAttempt('b', { maxAttempts: 51 })).lockedOut).toBe(true);
    setBruteForceStore(new InMemorySecurityStore());
  });
});

describe('SignInGate', () => {
  it('tries five of 50 wrong guesses, then refuses the rest', async () => {
    setBruteForceStore(new InMemorySecurityStore());
    expect(await burst(50, () => false, 'c')).toEqual({ tried: 5, most: 5, refused: 45, left: 0 });
  });

  it('tries only what is left after earlier failures', async () => {
    setBruteForceStore(new InMemorySecurityStore());
    for (let i = 0; i < 3; i++) await recordFailedAttempt('d');
    expect(await burst(20, () => false, 'd')).toMatchObject({ tried: 2, refused: 18, left: 0 });
  });

  it('lets 50 honest sign-ins from one address through, a few at a time', async () => {
    setBruteForceStore(new InMemorySecurityStore());
    expect(await burst(50, () => true, 'e')).toEqual({ tried: 50, most: 5, refused: 0, left: 0 });
  });

  it('refuses when too many wait, and forgets visitors who left', async () => {
    setBruteForceStore(new InMemorySecurityStore());
    const gate = new SignInGate();
    const check = () => checkBruteForce('f');
    const turns = await Promise.all(Array.from({ length: 5 }, () => gate.enter('f', check)));
    const gone = new AbortController();
    const waiting = Array.from({ length: 100 }, () => gate.enter('f', check, gone.signal).catch(() => 'left'));
    await tick(5);
    expect(await gate.enter('f', check)).toMatchObject({ lockedOut: true, retryAfterMs: 1000 });
    gone.abort();
    expect(new Set(await Promise.all(waiting))).toEqual(new Set(['left']));
    for (const t of turns) { t.leave!(); t.leave!(); }
    expect(gate.size).toBe(0);
  });

  it('passes the turn on when the store fails', async () => {
    const gate = new SignInGate();
    await expect(gate.enter('g', async () => { throw new Error('store down'); })).rejects.toThrow('store down');
    expect(gate.size).toBe(0);
  });
});

describe('isAuthPath (goal 520)', () => {
  it.each(['/login', '/signin', '/sign-in', '/sign-in/', '/api/login', '/api/auth/login', '/api/v2/sign-in', '/de/sign-in', '/mfa'])('%s is guarded', (p) => {
    expect(isAuthPath(p, { i18n: { locales: ['en', 'de'], defaultLocale: 'en' } } as never)).toBe(true);
  });
  it.each(['/', '/api', '/blog/login-tips', '/signing', '/api/orders', '/api/session'])('%s is not', (p) => {
    expect(isAuthPath(p, {})).toBe(false);
  });
  it('authPaths adds to them', () => {
    expect(isAuthPath('/api/session', { authPaths: ['/api/session'] })).toBe(true);
  });
});
