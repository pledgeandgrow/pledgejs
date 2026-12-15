import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PledgeRequest } from 'pledgestack-shared';
import { requestScoped } from 'pledgestack-shared';
import {
  CookieJar, HeaderStore, NotFoundError, RedirectError, after, connection, cookies, csrfToken, getAfterCallbacks,
  getRedirectDestination, getSignedCookie, getSigningSecret, hasConfiguredSecret, headers, notFound, params, redirect,
  runWithRequestContext, searchParams, serverFetch, signCookieValue, untrustedInput, usedRequestData, verifyCookieValue,
  wasNotFoundCalled, clearRequestContext,
} from './server-utils';
import { hmacSha256Hex } from 'pledgestack-shared';

function req(over: Partial<PledgeRequest> = {}, url = 'http://localhost:3000/p?x=1'): PledgeRequest {
  return {
    method: 'GET',
    url: new URL(url),
    headers: { accept: 'text/html' },
    cookies: {},
    query: { x: '1' },
    params: { id: '7' },
    body: null,
    ...over,
  } as unknown as PledgeRequest;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('request-scoped helpers', () => {
  it('throw outside a request', () => {
    expect(() => cookies()).toThrow(/during request handling/);
    expect(getRedirectDestination()).toBeNull();
    expect(wasNotFoundCalled()).toBe(false);
    clearRequestContext();
  });

  it('read headers, search params, params and cookies (sync and await)', async () => {
    const r = req({ cookies: { a: '1' } });
    await runWithRequestContext(r, async () => {
      expect(usedRequestData(r)).toBe(false);
      expect(searchParams().x).toBe('1');
      expect((await params()).id).toBe('7');
      expect(usedRequestData(r)).toBe(false);
      expect((await headers()).accept).toBe('text/html');
      expect(usedRequestData(r)).toBe(true);
      expect(cookies().a).toBe('1');
    });
  });

  it('header setter mutates response headers', () => {
    const r = req();
    runWithRequestContext(r, () => {
      const h = headers((s) => {
        s.set('X-A', '1');
        s.append('X-A', '2');
        s.append('X-B', 'b');
        s.delete('X-B');
        expect(s.get('X-A')).toBe('1, 2');
        expect(s.getAll()).toEqual({ 'X-A': '1, 2' });
      });
      expect(h['X-A']).toBe('1, 2');
    });
  });

  it('cookie setter marks Secure on https and makes the output personal', () => {
    const r = req({}, 'https://site.example/');
    runWithRequestContext(r, () => {
      cookies((c) => c.set('pref', 'a b'));
      const set = cookies((c) => c.clearSession());
      expect(set.pref).toBe('pref=a%20b; HttpOnly; Secure; SameSite=Lax');
      expect(set['__Host-session']).toContain('Max-Age=0');
    });
    expect(usedRequestData(req({ _responseCookies: { a: 'x' } } as never))).toBe(true);
    expect((r as unknown as { _responseHeaders: Record<string, string> })._responseHeaders['Clear-Site-Data']).toBe('"cookies", "storage"');
  });

  it('untrustedInput exposes the request input', () => {
    const r = req({ params: { id: '9' } });
    runWithRequestContext(r, () => {
      const input = untrustedInput();
      expect(input).toBeDefined();
      expect(input.params).toBeDefined();
      expect(usedRequestData(r)).toBe(true);
    });
    const pre = { marker: true };
    runWithRequestContext(req({ input: pre } as never), () => expect(untrustedInput()).toBe(pre));
  });

  it('redirect and notFound record state and throw', () => {
    runWithRequestContext(req(), () => {
      expect(() => redirect('/login' as never, 303)).toThrow(RedirectError);
      expect(getRedirectDestination()).toEqual({ destination: '/login', status: 303 });
      expect(() => notFound()).toThrow(NotFoundError);
      expect(wasNotFoundCalled()).toBe(true);
    });
    runWithRequestContext(req(), () => {
      expect(getRedirectDestination()).toBeNull();
      try { redirect('/x' as never); } catch (e) { expect((e as RedirectError).status).toBe(307); }
      expect(() => redirect('https://evil.example' as never)).toThrow();
    });
  });

  it('after() queues callbacks and connection() reports state', async () => {
    runWithRequestContext(req(), () => {
      expect(getAfterCallbacks()).toEqual([]);
      const cb = () => {};
      after(cb);
      expect(getAfterCallbacks()).toEqual([cb]);
    });
    await runWithRequestContext(req(), async () => {
      const c = connection();
      expect(c.isOpen).toBe(true);
      expect(c.isStreaming).toBe(false);
      await c.ready();
      expect(c.isStreaming).toBe(true);
    });
  });

  it('requestScoped gives one slot per request', () => {
    let n = 0;
    const make = () => ++n;
    runWithRequestContext(req(), () => {
      expect(requestScoped('k', make)).toBe(1);
      expect(requestScoped('k', make)).toBe(1);
    });
    runWithRequestContext(req(), () => expect(requestScoped('k', make)).toBe(2));
  });
});

describe('csrfToken', () => {
  it('reuses a valid cookie, rotates an invalid one, and reuses a pending one', () => {
    const good = 'a'.repeat(64);
    runWithRequestContext(req({ cookies: { __pledge_csrf: good } }), () => expect(csrfToken()).toBe(good));
    const r = req({ cookies: { __pledge_csrf: 'short' } });
    runWithRequestContext(r, () => {
      const t = csrfToken();
      expect(t).toMatch(/^[a-f0-9]{64}$/);
      expect(t).not.toBe('short');
      expect(csrfToken()).toBe(t);
      const jar = (r as unknown as { _responseCookies: Record<string, string> })._responseCookies;
      expect(jar.__pledge_csrf).toContain('HttpOnly');
      expect(jar.__pledge_csrf).toContain('Path=/');
    });
  });

  it('uses the __Host- cookie on https', () => {
    const r = req({}, 'https://site.example/');
    runWithRequestContext(r, () => {
      csrfToken();
      const jar = (r as unknown as { _responseCookies: Record<string, string> })._responseCookies;
      expect(Object.keys(jar)).toEqual(['__Host-pledge_csrf']);
      expect(jar['__Host-pledge_csrf']).toContain('Secure');
    });
  });
});

describe('signed cookies', () => {
  it('uses PLEDGE_SECRET / SESSION_SECRET when configured', () => {
    vi.stubEnv('PLEDGE_SECRET', undefined);
    vi.stubEnv('SESSION_SECRET', 'sess-secret');
    expect(getSigningSecret()).toBe('sess-secret');
    expect(hasConfiguredSecret()).toBe(true);
  });

  it('round-trips v2 values bound to the cookie name', () => {
    vi.stubEnv('PLEDGE_SECRET', 'k1');
    const s = signCookieValue('admin.role', 'role');
    expect(verifyCookieValue(s, 'role')).toBe('admin.role');
    expect(verifyCookieValue(s, 'other')).toBeNull();
    expect(verifyCookieValue(s.replace('admin', 'adm1n'), 'role')).toBeNull();
    expect(verifyCookieValue('garbage', 'role')).toBeNull();
    expect(verifyCookieValue('v9.a.b', 'role')).toBeNull();
  });

  it('accepts legacy v1 only behind PLEDGE_ACCEPT_LEGACY_COOKIES', () => {
    vi.stubEnv('PLEDGE_SECRET', 'k1');
    const v1 = `v1.yes.${hmacSha256Hex('k1', 'cookie:yes')}`;
    expect(verifyCookieValue(v1, 'any')).toBeNull();
    vi.stubEnv('PLEDGE_ACCEPT_LEGACY_COOKIES', '1');
    expect(verifyCookieValue(v1, 'any')).toBe('yes');
    expect(verifyCookieValue(`v1.yes.${'0'.repeat(64)}`, 'any')).toBeNull();
  });

  it('getSignedCookie verifies the request cookie', () => {
    vi.stubEnv('PLEDGE_SECRET', 'k2');
    const signed = signCookieValue('42', 'uid');
    runWithRequestContext(req({ cookies: { uid: signed, bad: 'v2.1.x' } }), () => {
      expect(getSignedCookie('uid')).toBe('42');
      expect(getSignedCookie('bad')).toBeNull();
      expect(getSignedCookie('missing')).toBeNull();
    });
  });

  it('generates a random secret when unset, warning once in production', () => {
    vi.stubEnv('PLEDGE_SECRET', '');
    vi.stubEnv('SESSION_SECRET', '');
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(hasConfiguredSecret()).toBe(false);
    const a = getSigningSecret();
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(getSigningSecret()).toBe(a);
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe('CookieJar', () => {
  it('builds attributes and enforces SameSite=None => Secure', () => {
    const store: Record<string, string> = {};
    const jar = new CookieJar(store);
    jar.set('a', 'v', { httpOnly: false, sameSite: 'none', maxAge: 10, expires: new Date(0), path: '/x', domain: 'example.com' });
    expect(jar.get('a')).toBe('a=v; Secure; SameSite=None; Max-Age=10; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/x; Domain=example.com');
    jar.set('b', 'v', { sameSite: 'strict' });
    expect(jar.get('b')).toBe('b=v; HttpOnly; SameSite=Strict');
    expect(Object.keys(jar.getAll())).toEqual(['a', 'b']);
  });

  it('rejects header-injection in names and domains', () => {
    const jar = new CookieJar({});
    expect(() => jar.set('a\r\nX-Evil: 1', 'v')).toThrow(/Invalid cookie name/);
    expect(() => jar.set('a b', 'v')).toThrow(/Invalid cookie name/);
    expect(() => jar.set('a', 'v', { domain: 'x.com\r\nSet-Cookie: y=1' })).toThrow(/Invalid cookie domain/);
    expect(() => jar.set('a', 'v', { path: '/\n' })).toThrow(/Invalid cookie path/);
  });

  it('session helpers enforce the __Host- rules', () => {
    const jar = new CookieJar({});
    expect(() => jar.setSession('s', 'v', { domain: 'x.com' })).toThrow(/Domain/);
    jar.setSession('__Host-s', 'v', { sameSite: 'strict' });
    expect(jar.get('__Host-s')).toBe('__Host-s=v; HttpOnly; Secure; SameSite=Strict; Path=/');
    const id = jar.rotateSession();
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect(jar.get('__Host-session')).toContain(id);
    jar.clearSession('__Host-session');
    expect(jar.get('__Host-session')).toContain('Max-Age=0');
  });

  it('setSigned writes a verifiable HttpOnly value', () => {
    vi.stubEnv('PLEDGE_SECRET', 'k3');
    const jar = new CookieJar({}, { secure: true });
    jar.setSigned('role', 'user', { httpOnly: false });
    const raw = jar.get('role')!;
    expect(raw).toContain('HttpOnly');
    expect(raw).toContain('Secure');
    const value = decodeURIComponent(raw.split(';')[0].slice('role='.length));
    expect(verifyCookieValue(value, 'role')).toBe('user');
  });

  it('HeaderStore works standalone', () => {
    const h = new HeaderStore({});
    h.append('A', '1');
    expect(h.get('A')).toBe('1');
  });
});

describe('serverFetch', () => {
  it('returns an SSRF-hardened fetch that blocks loopback', async () => {
    const f = serverFetch();
    expect(typeof f).toBe('function');
    await expect(f('http://127.0.0.1:1/')).rejects.toThrow();
  });
});
