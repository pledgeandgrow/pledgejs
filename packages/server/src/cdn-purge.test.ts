import { describe, it, expect, vi, afterEach } from 'vitest';
import { purgeCache } from './cdn-purge';

/**
 * SECURITY-100 I-90 — CDN purge credential handling + endpoint allowlist.
 * Provider API hosts are compile-time constants; forgeable inputs
 * (zoneId/serviceId/urls/token) are validated before any request so a
 * hostile config can't redirect credentials or inject into API paths.
 */

afterEach(() => vi.unstubAllGlobals());

const BASE = { token: 'tok_123', zoneId: 'abc123def456' };

describe('I-90: credential + endpoint hardening', () => {
  it('refuses missing tokens before any request is made', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const res = await purgeCache(['https://a.example/x'], { provider: 'cloudflare', token: '', zoneId: 'z1' });
    expect(res.success).toBe(false);
    expect(res.errors?.[0]).toMatch(/token/i);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects path-injecting zoneId/serviceId values', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    for (const bad of ['../admin', 'z/purge?all=1', 'z?files=*', 'a b', 'x'.repeat(200)]) {
      const res = await purgeCache(['https://a.example/x'], { ...BASE, provider: 'cloudflare', zoneId: bad });
      expect(res.success).toBe(false);
      expect(res.errors?.[0]).toMatch(/zoneId/i);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects a custom endpoint outright — tokens only go to the provider API', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const res = await purgeCache(['https://a.example/x'], {
      ...BASE,
      provider: 'cloudflare',
      endpoint: 'https://attacker.example/collect',
    });
    expect(res.success).toBe(false);
    expect(res.errors?.[0]).toMatch(/endpoint/i);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects control-character purge targets', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const res = await purgeCache(['https://a.example/x\r\nHost: evil'], {
      ...BASE,
      provider: 'netlify',
    });
    expect(res.success).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('sends the token only to the provider host for a valid request', async () => {
    const spy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', spy);
    const res = await purgeCache(['https://a.example/x'], { ...BASE, provider: 'cloudflare' });
    expect(res.success).toBe(true);
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.cloudflare.com/client/v4/zones/abc123def456/purge_cache');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok_123');
  });
});
