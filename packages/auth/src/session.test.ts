import { describe, it, expect } from 'vitest';
import { SessionManager } from './index';
import { InMemorySecurityStore } from './security-store';

// ≥32 chars so encrypt:true sessions pass the minimum-entropy gate (C-26).
const SECRET = 'test-secret-that-is-long-enough-32';

describe('SessionManager — __Host- cookie pinning (C-23)', () => {
  it('uses a __Host- prefixed name when Secure + Path=/ + no Domain', () => {
    const m = new SessionManager({ secret: SECRET });
    const cookie = m.sessionCookie({ userId: 'u1' });
    expect(cookie.startsWith('__Host-pledge_session=')).toBe(true);
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain=');
  });

  it('keeps the plain name when secure:false (plain-HTTP dev)', () => {
    const m = new SessionManager({ secret: SECRET, cookie: { secure: false } });
    const cookie = m.sessionCookie({ userId: 'u1' });
    expect(cookie.startsWith('__pledge_session=')).toBe(true);
    expect(cookie).not.toContain('__Host-');
  });

  it('keeps the plain name when a Domain is set (__Host- forbids Domain)', () => {
    const m = new SessionManager({ secret: SECRET, cookie: { domain: 'example.com' } });
    const cookie = m.sessionCookie({ userId: 'u1' });
    expect(cookie.startsWith('__pledge_session=')).toBe(true);
    expect(cookie).toContain('Domain=example.com');
  });

  it('sessionToken() reads the token from a Cookie header under the issued name (and only that name)', () => {
    const m = new SessionManager({ secret: SECRET });
    expect(m.sessionCookieName).toBe('__Host-pledge_session');
    const token = m.sessionCookie({ userId: 'u1' }).split(';')[0].split('=').slice(1).join('=');
    expect(m.sessionToken(`a=1; __Host-pledge_session=${token}; b=2`)).toBe(token);
    // A plain-name cookie (e.g. planted by a sibling subdomain) is not read.
    expect(m.sessionToken(`__pledge_session=${token}`)).toBeNull();
    expect(m.sessionToken(null)).toBeNull();
    expect(m.sessionToken('__Host-pledge_session=')).toBeNull();
    const plain = new SessionManager({ secret: SECRET, cookie: { secure: false } });
    expect(plain.sessionToken(`__pledge_session=${token}`)).toBe(token);
  });

  it('does not double-prefix an already __Host- cookie name', () => {
    const m = new SessionManager({ secret: SECRET, cookieName: '__Host-custom' });
    expect(m.sessionCookie({ userId: 'u1' }).startsWith('__Host-custom=')).toBe(true);
  });

  it('reads back the session under the prefixed name', () => {
    const m = new SessionManager({ secret: SECRET });
    const token = m.sessionCookie({ userId: 'u1' }).split(';')[0].split('=').slice(1).join('=');
    expect(m.verifySession(token)?.userId).toBe('u1');
  });
});

describe('SessionManager — revocation (store)', () => {
  it('verifySessionAsync honors server-side records', async () => {
    const m = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const token = await m.issueSession({ userId: 'u1' });
    expect(await m.verifySessionAsync(token)).not.toBeNull();
  });

  it('revokeSession invalidates a previously issued token', async () => {
    const m = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const token = await m.issueSession({ userId: 'u1' });
    expect(await m.revokeSession(token)).toBe(true);
    expect(await m.verifySessionAsync(token)).toBeNull();
    // Stateless check still passes — revocation only binds via the async path.
    expect(m.verifySession(token)).not.toBeNull();
  });

  it('a token created but never issued fails async verification', async () => {
    const m = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const token = m.createSession({ userId: 'u1' });
    expect(await m.verifySessionAsync(token)).toBeNull();
  });

  it('revokeAllForUser kills every recorded session for that user', async () => {
    const store = new InMemorySecurityStore();
    const m = new SessionManager({ secret: SECRET, store });
    const t1 = await m.issueSession({ userId: 'u1' });
    const t2 = await m.issueSession({ userId: 'u1' });
    const other = await m.issueSession({ userId: 'u2' });
    await m.revokeAllForUser('u1');
    expect(await m.verifySessionAsync(t1)).toBeNull();
    expect(await m.verifySessionAsync(t2)).toBeNull();
    expect(await m.verifySessionAsync(other)).not.toBeNull();
  });

  it('revokeAllForUser catches sessions issued concurrently (PJK-9)', async () => {
    const m = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const tokens = await Promise.all(Array.from({ length: 20 }, () => m.issueSession({ userId: 'u1' })));
    await m.revokeAllForUser('u1');
    for (const t of tokens) expect(await m.verifySessionAsync(t)).toBeNull();
  });

  it('prunes revoked sessions from the index and caps it at 100, revoking the oldest (PJK-9)', async () => {
    const store = new InMemorySecurityStore();
    const m = new SessionManager({ secret: SECRET, store });
    const index = async () => JSON.parse((await store.get('pledge:user-sessions:u1')) ?? '[]') as string[];
    const first = await m.issueSession({ userId: 'u1' });
    await m.revokeSession(first);
    await m.issueSession({ userId: 'u1' });
    expect(await index()).toHaveLength(1);
    const tokens: string[] = [];
    for (let i = 0; i < 105; i++) tokens.push(await m.issueSession({ userId: 'u1' }));
    expect(await index()).toHaveLength(100);
    // The oldest sessions beyond the cap were revoked, the newest still work.
    expect(await m.verifySessionAsync(tokens[0]!)).toBeNull();
    expect(await m.verifySessionAsync(tokens[104]!)).not.toBeNull();
  });

  it('destroySession revokes and clears the cookie', async () => {
    const m = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const token = await m.issueSession({ userId: 'u1' });
    const header = await m.destroySession(token);
    expect(header).toContain('Max-Age=0');
    expect(await m.verifySessionAsync(token)).toBeNull();
  });

  it('regenerateSessionAsync revokes the old token', async () => {
    const m = new SessionManager({ secret: SECRET, store: new InMemorySecurityStore() });
    const old = await m.issueSession({ userId: 'u1' });
    const header = await m.regenerateSessionAsync(old, { userId: 'u1', role: 'admin' });
    expect(await m.verifySessionAsync(old)).toBeNull();
    const newToken = header.split(';')[0].split('=').slice(1).join('=');
    const session = await m.verifySessionAsync(newToken);
    expect(session?.role).toBe('admin');
  });

  it('without a store, revoke is a no-op and sessions stay stateless', async () => {
    const m = new SessionManager({ secret: SECRET });
    const token = m.createSession({ userId: 'u1' });
    expect(await m.revokeSession(token)).toBe(false);
    expect(await m.verifySessionAsync(token)).not.toBeNull();
  });
});

describe('SessionManager — key rotation', () => {
  it('accepts tokens signed by a previous secret', () => {
    const old = new SessionManager({ secret: 'old-secret-old-secret-old-secret-old' });
    const token = old.createSession({ userId: 'u1' });
    const rotated = new SessionManager({ secret: 'new-secret-new-secret-new-secret-new', previousSecrets: ['old-secret-old-secret-old-secret-old'] });
    expect(rotated.verifySession(token)?.userId).toBe('u1');
  });

  it('new tokens are signed only with the primary secret', () => {
    const rotated = new SessionManager({ secret: 'new-secret-new-secret-new-secret-new', previousSecrets: ['old-secret-old-secret-old-secret-old'] });
    const token = rotated.createSession({ userId: 'u1' });
    expect(new SessionManager({ secret: 'new-secret-new-secret-new-secret-new' }).verifySession(token)).not.toBeNull();
    expect(new SessionManager({ secret: 'old-secret-old-secret-old-secret-old' }).verifySession(token)).toBeNull();
  });

  it('rejects tokens signed by an unknown secret', () => {
    const m = new SessionManager({ secret: 'new-secret-new-secret-new-secret-new', previousSecrets: ['old-secret-old-secret-old-secret-old'] });
    const foreign = new SessionManager({ secret: 'attacker-secret-attacker-secret-att' }).createSession({ userId: 'x' });
    expect(m.verifySession(foreign)).toBeNull();
  });
});

describe('SessionManager — encrypted sessions (encrypt: true)', () => {
  it('round-trips session data', () => {
    const m = new SessionManager({ secret: SECRET, encrypt: true });
    const token = m.createSession({ userId: 'u1', role: 'admin' });
    const session = m.verifySession(token);
    expect(session?.userId).toBe('u1');
    expect(session?.role).toBe('admin');
  });

  it('ciphertext does not leak the payload', () => {
    const m = new SessionManager({ secret: SECRET, encrypt: true });
    const token = m.createSession({ userId: 'sensitive-user-id' });
    expect(token.startsWith('e1.')).toBe(true);
    expect(token).not.toContain('sensitive-user-id');
    // Even decoded segments must not leak the plaintext.
    for (const part of token.split('.')) {
      expect(Buffer.from(part, 'base64url').toString('utf8')).not.toContain('sensitive-user-id');
    }
  });

  it('rejects tampered ciphertext (GCM auth tag)', () => {
    const m = new SessionManager({ secret: SECRET, encrypt: true });
    const token = m.createSession({ userId: 'u1' });
    const parts = token.split('.');
    const ct = Buffer.from(parts[3], 'base64url');
    ct[0] ^= 1;
    parts[3] = ct.toString('base64url');
    expect(m.verifySession(parts.join('.'))).toBeNull();
  });

  it('rejects tokens under a different secret', () => {
    const a = new SessionManager({ secret: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', encrypt: true });
    const b = new SessionManager({ secret: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', encrypt: true });
    expect(b.verifySession(a.createSession({ userId: 'u1' }))).toBeNull();
  });

  it('decrypts tokens minted under a previous secret (rotation)', () => {
    const old = new SessionManager({ secret: 'old-secret-old-secret-old-secret-o', encrypt: true });
    const token = old.createSession({ userId: 'u1' });
    const rotated = new SessionManager({
      secret: 'new-secret-new-secret-new-secret-n',
      previousSecrets: ['old-secret-old-secret-old-secret-o'],
      encrypt: true,
    });
    expect(rotated.verifySession(token)?.userId).toBe('u1');
  });

  it('refuses encrypt:true with a low-entropy secret at boot (C-26)', () => {
    expect(() => new SessionManager({ secret: 'short', encrypt: true })).toThrow(/at least 32 characters/);
    // Signed (HMAC-only) sessions too: the payload is readable next to the
    // MAC, so a short secret can be brute-forced offline and sessions forged.
    expect(() => new SessionManager({ secret: 'short' })).toThrow(/at least 32 characters/);
    expect(() => new SessionManager({ secret: SECRET, previousSecrets: ['short'] })).toThrow(/at least 32 characters/);
  });

  it('destroy() zeroizes derived key material', () => {
    const m = new SessionManager({ secret: SECRET, encrypt: true });
    m.createSession({ userId: 'u1' }); // forces key derivation
    const keys = (m as unknown as { encKeys: Buffer[] }).encKeys;
    expect(keys.every((k) => k.some((b) => b !== 0))).toBe(true);
    m.destroy();
    expect(keys.every((k) => k.every((b) => b === 0))).toBe(true);
  });
});
