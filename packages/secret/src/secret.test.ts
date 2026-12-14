import { describe, it, expect } from 'vitest';
import { inspect } from 'node:util';
import { Secret, SecretLeakError, secret, secretFromEnv, isSecret, redactSecrets } from './index';

describe('ROADMAP goal 41: Secret<T>', () => {
  const s = secret('sk_live_123', 'STRIPE_KEY');

  it('throws on toString, template literals, concatenation and JSON.stringify', () => {
    expect(() => String(s)).toThrow(SecretLeakError);
    expect(() => `${s}`).toThrow(SecretLeakError);
    expect(() => (s as unknown as string) + '').toThrow(SecretLeakError);
    expect(() => JSON.stringify({ key: s })).toThrow(/serialized to JSON/);
    expect(() => s.valueOf()).toThrow(SecretLeakError);
  });

  it('is redacted in console/inspect output and invisible to enumeration', () => {
    expect(inspect(s)).toBe('Secret(STRIPE_KEY)');
    expect(inspect({ s })).not.toContain('sk_live');
    expect(Object.keys(s)).toEqual([]);
    expect(JSON.stringify(Object.assign({}, s))).toBe('{}');
  });

  it('reveals only through the explicit escape hatch', () => {
    expect(s.reveal()).toBe('sk_live_123');
    expect(s.map((v) => v.length).reveal()).toBe(11);
    expect(isSecret(s)).toBe(true);
    expect(isSecret('sk_live_123')).toBe(false);
  });

  it('compares without leaking', () => {
    expect(s.equals('sk_live_123')).toBe(true);
    expect(s.equals(secret('sk_live_124'))).toBe(false);
  });

  it('redactSecrets strips secrets from log payloads, including nested and cyclic ones', () => {
    const payload: Record<string, unknown> = { user: 'a', auth: { token: s }, list: [s, 1] };
    payload.self = payload;
    expect(redactSecrets(payload)).toEqual({ user: 'a', auth: { token: '[REDACTED]' }, list: ['[REDACTED]', 1], self: '[Circular]' });
  });

  it('secretFromEnv fails at boot on a missing variable and labels by name', () => {
    expect(() => secretFromEnv('NOPE', {})).toThrow(/NOPE/);
    const k = secretFromEnv('API_KEY', { API_KEY: 'v' });
    expect(k).toBeInstanceOf(Secret);
    expect(inspect(k)).toBe('Secret(API_KEY)');
  });

  it('refuses to load in a browser (second line of defence after PP-SEC-001)', async () => {
    const g = globalThis as Record<string, unknown>;
    g.window = {};
    g.document = {};
    try {
      const { vi } = await import('vitest');
      vi.resetModules();
      await expect(import('./index')).rejects.toThrow(/server-only/);
    } finally {
      delete g.window;
      delete g.document;
    }
  });
});
