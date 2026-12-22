import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { ApiKeyRotationManager, generateApiKey, hashApiKey, verifyApiKey } from './api-key';
import { ApiKeyManager } from './api-key-management';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('standalone api-key helpers', () => {
  it('generateApiKey produces pk_<id>.<secret>', () => {
    const k = generateApiKey();
    expect(k.keyId).toMatch(/^pk_[0-9a-f]{24}$/);
    expect(k.keySecret).toMatch(/^[0-9a-f]{64}$/);
    expect(k.fullKey).toBe(`${k.keyId}.${k.keySecret}`);
  });

  it('verifyApiKey accepts the right secret only', () => {
    const h = hashApiKey('secret-value', 'hmac');
    expect(verifyApiKey('secret-value', h, 'hmac')).toBe(true);
    expect(verifyApiKey('secret-valuX', h, 'hmac')).toBe(false);
    expect(verifyApiKey('secret-value', h, 'other-hmac')).toBe(false);
    expect(verifyApiKey('secret-value', 'short', 'hmac')).toBe(false);
  });
});

describe('ApiKeyRotationManager', () => {
  it('validates the active key and rejects tampered / malformed keys', () => {
    const m = new ApiKeyRotationManager({ secret: 's' });
    const k = m.createKey();
    expect(m.getActiveKeyId()).toBe(k.keyId);
    expect(m.validate(k.fullKey)?.keyId).toBe(k.keyId);
    expect(m.validate(`${k.keyId}.${'0'.repeat(64)}`)).toBeNull();
    expect(m.validate('no-dot')).toBeNull();
    expect(m.validate('a.b.c')).toBeNull();
    expect(m.validate(`pk_unknown.${k.keySecret}`)).toBeNull();
  });

  it('records last use and notifies on new IPs only once', () => {
    const onNewIp = vi.fn();
    const m = new ApiKeyRotationManager({ secret: 's', onNewIp });
    const k = m.createKey();
    m.validate(k.fullKey, '1.1.1.1');
    m.validate(k.fullKey, '1.1.1.1');
    m.validate(k.fullKey, '2.2.2.2');
    m.validate(k.fullKey);
    expect(onNewIp).toHaveBeenCalledTimes(2);
    expect(onNewIp).toHaveBeenNthCalledWith(1, k.keyId, '1.1.1.1', Date.now());
    const [rec] = m.getAllKeys();
    expect(rec.knownIps).toEqual(['1.1.1.1', '2.2.2.2']);
    expect(rec.lastUsedAt).toBe(Date.now());
  });

  it('rotate keeps the old key valid for the grace period, then rejects it', () => {
    const onRotate = vi.fn();
    const m = new ApiKeyRotationManager({ secret: 's', gracePeriod: 60, onRotate });
    const old = m.createKey();
    const next = m.rotate();
    expect(onRotate).toHaveBeenCalledWith(old.keyId, next.keyId, Date.now());
    expect(m.getActiveKeyId()).toBe(next.keyId);
    expect(m.validate(next.fullKey)?.version).toBe(2);
    expect(m.validate(old.fullKey)?.active).toBe(false);

    vi.advanceTimersByTime(60_000);
    expect(m.validate(old.fullKey)).toBeNull();
    expect(m.getAllKeys().map((k) => k.keyId)).toEqual([next.keyId]);
    expect(m.validate(next.fullKey)).not.toBeNull();
  });

  it('rotate without an existing key just creates one (no callback)', () => {
    const onRotate = vi.fn();
    const m = new ApiKeyRotationManager({ secret: 's', onRotate });
    const k = m.rotate();
    expect(onRotate).not.toHaveBeenCalled();
    expect(m.validate(k.fullKey)?.version).toBe(1);
  });

  it('invalidate revokes immediately; cleanup removes expired keys', () => {
    const m = new ApiKeyRotationManager({ secret: 's', gracePeriod: 10 });
    const a = m.createKey();
    expect(m.invalidate(a.keyId)).toBe(true);
    expect(m.invalidate('pk_missing')).toBe(false);
    expect(m.validate(a.fullKey)).toBeNull();

    const b = m.createKey();
    m.rotate();
    expect(m.cleanup()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(m.cleanup()).toBe(1);
    expect(m.validate(b.fullKey)).toBeNull();
  });

  it('tracks rotation schedule', () => {
    const m = new ApiKeyRotationManager({ secret: 's', rotationInterval: 100 });
    m.createKey();
    expect(m.getNextRotation()).toBe(Date.now() + 100_000);
    expect(m.needsRotation()).toBe(false);
    vi.advanceTimersByTime(100_001);
    expect(m.needsRotation()).toBe(true);
    m.rotate();
    expect(m.needsRotation()).toBe(false);
  });

  it('uses 90-day default rotation interval', () => {
    const m = new ApiKeyRotationManager({ secret: 's' });
    m.createKey();
    expect(m.getNextRotation() - Date.now()).toBe(90 * 24 * 60 * 60 * 1000);
  });
});

describe('ApiKeyManager', () => {
  it('creates keys that validate, tracks usage and IP', () => {
    const m = new ApiKeyManager('hmac');
    const { key, record } = m.create({ name: 'ci', userId: 'u1', scopes: { routes: ['/api/*'] } });
    expect(record.expiresAt).toBeUndefined();
    const r = m.validate(key, '9.9.9.9');
    expect(r.valid).toBe(true);
    expect(r.key?.id).toBe(record.id);
    expect(r.key?.usageCount).toBe(1);
    expect(r.key?.lastIp).toBe('9.9.9.9');
    expect(m.getKey(record.id)).toBe(record);
    expect(m.getKeysForUser('u1')).toHaveLength(1);
    expect(m.getKeysForUser('u2')).toHaveLength(0);
  });

  it('rejects malformed and unknown keys', () => {
    const m = new ApiKeyManager('hmac');
    m.create({ name: 'k', userId: 'u', scopes: {} });
    expect(m.validate('garbage')).toEqual({ valid: false, reason: 'Invalid key format' });
    expect(m.validate(generateApiKey().fullKey)).toEqual({ valid: false, reason: 'Invalid API key' });
  });

  it('rejects keys created under a different hash secret', () => {
    const a = new ApiKeyManager('one');
    const b = new ApiKeyManager('two');
    const { key } = a.create({ name: 'k', userId: 'u', scopes: {} });
    expect(b.validate(key).valid).toBe(false);
  });

  it('expires keys', () => {
    const m = new ApiKeyManager('hmac');
    const { key, record } = m.create({ name: 'k', userId: 'u', scopes: {}, expiresIn: 60 });
    expect(record.expiresAt).toBe(Date.now() + 60_000);
    expect(m.validate(key).valid).toBe(true);
    vi.advanceTimersByTime(60_001);
    expect(m.validate(key).valid).toBe(false);
  });

  it('revokes keys', () => {
    const m = new ApiKeyManager('hmac');
    const { key, record } = m.create({ name: 'k', userId: 'u', scopes: {} });
    expect(m.revoke(record.id)).toBe(true);
    expect(m.revoke('missing')).toBe(false);
    expect(m.validate(key).valid).toBe(false);
    expect(m.rotate(record.id)).toBeNull();
    expect(m.rotate('missing')).toBeNull();
  });

  it('rate limits per key and resets after the window', () => {
    const m = new ApiKeyManager('hmac');
    const { key } = m.create({ name: 'k', userId: 'u', scopes: {}, rateLimit: { maxRequests: 2, windowSeconds: 10 } });
    expect(m.validate(key).valid).toBe(true);
    expect(m.validate(key).valid).toBe(true);
    expect(m.validate(key)).toEqual({ valid: false, reason: 'Rate limit exceeded' });
    vi.advanceTimersByTime(10_001);
    expect(m.validate(key).valid).toBe(true);
  });

  it('rotate issues a new key and keeps the old one during the grace period', () => {
    const m = new ApiKeyManager('hmac');
    const { key: oldKey, record } = m.create({ name: 'k', userId: 'u', scopes: { methods: ['GET'] } });
    const rotated = m.rotate(record.id, 30)!;
    expect(rotated.record.rotatedFrom).toBe(record.id);
    expect(rotated.record.scopes).toEqual({ methods: ['GET'] });
    expect(rotated.record.usageCount).toBe(0);
    expect(m.validate(rotated.key).valid).toBe(true);
    expect(m.validate(oldKey).valid).toBe(true);
    vi.advanceTimersByTime(30_001);
    expect(m.validate(oldKey).valid).toBe(false);
    expect(m.validate(rotated.key).valid).toBe(true);
  });

  it('rotate() does not resurrect an expired key or extend a short-lived one', () => {
    const m = new ApiKeyManager('hmac');
    const { key, record } = m.create({ name: 'k', userId: 'u', scopes: {}, expiresIn: 1 });
    vi.advanceTimersByTime(5_000);
    expect(m.validate(key).valid).toBe(false);
    expect(m.rotate(record.id)).toBeNull();
    expect(m.validate(key).valid).toBe(false);

    const short = m.create({ name: 's', userId: 'u', scopes: {}, expiresIn: 10 });
    expect(m.rotate(short.record.id, 3600)).not.toBeNull();
    vi.advanceTimersByTime(10_001);
    expect(m.validate(short.key).valid).toBe(false);
  });

  it('validates against the record named by the key id only (PJK-19)', () => {
    const m = new ApiKeyManager('hmac');
    const a = m.create({ name: 'a', userId: 'u', scopes: {} });
    const b = m.create({ name: 'b', userId: 'u', scopes: {} });
    expect(a.record.publicId).toBe(a.key.split('.')[0]);
    // b's secret under a's id is not a valid key.
    const mixed = `${a.key.split('.')[0]}.${b.key.split('.')[1]}`;
    expect(m.validate(mixed)).toEqual({ valid: false, reason: 'Invalid API key' });
    expect(m.validate(b.key).key?.id).toBe(b.record.id);
  });

  it('revoke and cleanup drop per-key rate-limit state (PJK-19)', () => {
    const m = new ApiKeyManager('hmac');
    const state = (m as unknown as { rateLimitState: Map<string, unknown> }).rateLimitState;
    const a = m.create({ name: 'a', userId: 'u', scopes: {}, rateLimit: { maxRequests: 5, windowSeconds: 10 } });
    const b = m.create({ name: 'b', userId: 'u', scopes: {}, rateLimit: { maxRequests: 5, windowSeconds: 10 }, expiresIn: 1 });
    m.validate(a.key);
    m.validate(b.key);
    expect(state.size).toBe(2);
    m.revoke(a.record.id);
    expect(state.has(a.record.id)).toBe(false);
    vi.advanceTimersByTime(2000);
    m.cleanup();
    expect(state.size).toBe(0);
  });

  it('cleanup removes revoked and expired keys only', () => {
    const m = new ApiKeyManager('hmac');
    const a = m.create({ name: 'a', userId: 'u', scopes: {} });
    m.create({ name: 'b', userId: 'u', scopes: {}, expiresIn: 1 });
    const c = m.create({ name: 'c', userId: 'u', scopes: {} });
    m.revoke(a.record.id);
    vi.advanceTimersByTime(2000);
    expect(m.cleanup()).toBe(2);
    expect(m.getKeysForUser('u').map((r) => r.id)).toEqual([c.record.id]);
  });

  describe('canAccess', () => {
    const m = new ApiKeyManager('hmac');
    const mk = (scopes: Parameters<ApiKeyManager['create']>[0]['scopes']) =>
      m.create({ name: 'k', userId: 'u', scopes }).record;

    it('allows everything with empty scopes', () => {
      expect(m.canAccess(mk({}), '/anything', 'DELETE')).toBe(true);
    });

    it('matches routes exactly, by prefix with segment boundary, and by wildcard', () => {
      const r = mk({ routes: ['/health', '/api/*', '/v*/users'] });
      expect(m.canAccess(r, '/health', 'GET')).toBe(true);
      expect(m.canAccess(r, '/api', 'GET')).toBe(true);
      expect(m.canAccess(r, '/api/x/y', 'GET')).toBe(true);
      expect(m.canAccess(r, '/apiary', 'GET')).toBe(false);
      expect(m.canAccess(r, '/v2/users', 'GET')).toBe(true);
      expect(m.canAccess(r, '/v2/users/1', 'GET')).toBe(false);
      expect(m.canAccess(r, '/healthz', 'GET')).toBe(false);
      expect(m.canAccess(mk({ routes: ['*'] }), '/x', 'GET')).toBe(true);
    });

    it('escapes regex metacharacters in wildcard patterns', () => {
      const r = mk({ routes: ['/file.*'] });
      expect(m.canAccess(r, '/file.txt', 'GET')).toBe(true);
      expect(m.canAccess(r, '/fileXtxt', 'GET')).toBe(false);
    });

    it('an inner * stays within one segment and ? is literal (PJK-19)', () => {
      const r = mk({ routes: ['/v*/users', '/q?x*'] });
      expect(m.canAccess(r, '/v2/users', 'GET')).toBe(true);
      expect(m.canAccess(r, '/v2/admin/x/users', 'GET')).toBe(false);
      expect(m.canAccess(r, '/q?x1', 'GET')).toBe(true);
      expect(m.canAccess(r, '/x1', 'GET')).toBe(false);
      expect(m.canAccess(r, '/qx1', 'GET')).toBe(false);
    });

    it('matches methods case-insensitively', () => {
      const r = mk({ methods: ['get'] });
      expect(m.canAccess(r, '/x', 'GET')).toBe(true);
      expect(m.canAccess(r, '/x', 'POST')).toBe(false);
    });

    it('enforces resource and permission scopes with * wildcard', () => {
      const r = mk({ resources: ['*'], permissions: ['read'] });
      expect(m.canAccess(r, '/x', 'GET', { resource: 'any', permission: 'read' })).toBe(true);
      expect(m.canAccess(r, '/x', 'GET', { resource: 'any', permission: 'write' })).toBe(false);
      expect(m.canAccess(r, '/x', 'GET', { resource: 'any' })).toBe(false);
      expect(m.canAccess(r, '/x', 'GET', { permission: 'read' })).toBe(false);
    });
  });
});
