import { describe, it, expect } from 'vitest';
import { createSessionManager } from './session-factory';
import { InMemorySecurityStore } from './security-store';

const ENV = { PLEDGE_SESSION_SECRET: 'env-secret-value-env-secret-value-env' } as NodeJS.ProcessEnv;

describe('createSessionManager', () => {
  it('resolves the secret from PLEDGE_SESSION_SECRET', async () => {
    const m = await createSessionManager({}, ENV);
    const token = m.createSession({ userId: 'u1' });
    expect(m.verifySession(token)?.userId).toBe('u1');
  });

  it('throws when no secret is resolvable', async () => {
    await expect(createSessionManager({}, {} as NodeJS.ProcessEnv)).rejects.toThrow(/secret/);
  });

  it('config.secret takes precedence over the env var', async () => {
    const m = await createSessionManager({ secret: 'explicit-secret-explicit-secret-explicit' }, ENV);
    const token = m.createSession({ userId: 'u1' });
    // A manager keyed only by the env secret must not verify it.
    const envOnly = await createSessionManager({}, ENV);
    expect(envOnly.verifySession(token)).toBeNull();
  });

  it("store: 'memory' enables revocation", async () => {
    const m = await createSessionManager({ secret: 'store-secret-store-secret-store-secret', store: 'memory' }, ENV);
    const token = await m.issueSession({ userId: 'u1' });
    expect(await m.verifySessionAsync(token)).not.toBeNull();
    await m.revokeSession(token);
    expect(await m.verifySessionAsync(token)).toBeNull();
  });

  it('accepts a custom SecurityKeyValueStore object', async () => {
    const store = new InMemorySecurityStore();
    const m = await createSessionManager({ secret: 'store-secret-store-secret-store-secret', store }, ENV);
    const token = await m.issueSession({ userId: 'u1' });
    expect(await m.verifySessionAsync(token)).not.toBeNull();
  });

  it("store: 'redis' without a driver installed errors clearly", async () => {
    await expect(
      createSessionManager({ secret: 'store-secret-store-secret-store-secret', store: 'redis' }, ENV),
    ).rejects.toThrow(/ioredis|redis/);
  });

  it('passes through cookie/ttl/encrypt options', async () => {
    const m = await createSessionManager(
      { secret: 'a-secret-that-is-long-enough--32', encrypt: true, ttl: 60, cookieName: '__s' },
      ENV,
    );
    const token = m.createSession({ userId: 'u1' });
    expect(token.startsWith('e1.')).toBe(true);
    expect(m.verifySession(token)?.userId).toBe('u1');
  });

  it('PLEDGE_SESSION_PREVIOUS_SECRETS keeps retired secrets verifying (C-25)', async () => {
    const retired = 'old-secret-value-old-secret-old-sec';
    const fresh = 'new-secret-value-new-secret-new-sec';
    // A session minted under the retired secret still verifies after rotation.
    const old = await createSessionManager({ secret: retired }, {} as NodeJS.ProcessEnv);
    const token = old.createSession({ userId: 'u1' });
    const rotated = await createSessionManager(
      {},
      { PLEDGE_SESSION_SECRET: fresh, PLEDGE_SESSION_PREVIOUS_SECRETS: retired } as NodeJS.ProcessEnv,
    );
    expect(rotated.verifySession(token)?.userId).toBe('u1');
    // And new issues use the NEW secret — the old manager can't verify them.
    expect(old.verifySession(rotated.createSession({ userId: 'u2' }))).toBeNull();
  });
});
