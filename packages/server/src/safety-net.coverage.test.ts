import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkBruteForce, checkSecurityPatterns, clearFailedAttempts, clearSecurityWarnings, configureErrorBoundaryTelemetry, detectBot,
  emitSecurityWarning, getBruteForceState, recordFailedAttempt, reportBoundaryError, setBruteForceStore, stopBruteForceCleanup,
} from './safety-net';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearSecurityWarnings();
  configureErrorBoundaryTelemetry({});
});

describe('detectBot', () => {
  it('flags POSTs without a form/json content type', () => {
    const browserHeaders = {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      accept: 'text/html', 'accept-language': 'en', 'accept-encoding': 'gzip',
    };
    expect(detectBot({ headers: { ...browserHeaders, 'content-type': 'text/plain' }, method: 'POST' }).signals).toContain('POST without proper Content-Type');
    expect(detectBot({ headers: browserHeaders, method: 'POST' }).signals).toContain('POST without proper Content-Type');
    for (const ct of ['application/json', 'multipart/form-data; boundary=x', 'application/x-www-form-urlencoded']) {
      expect(detectBot({ headers: { ...browserHeaders, 'content-type': ct }, method: 'POST' }).signals).not.toContain('POST without proper Content-Type');
    }
  });
});

describe('brute force with a custom store', () => {
  function memStore() {
    const m = new Map<string, string>();
    return {
      m,
      store: {
        get: async (k: string) => m.get(k) ?? null,
        set: async (k: string, v: string) => { m.set(k, v); },
        delete: async (k: string) => { m.delete(k); },
      },
    };
  }

  it('tolerates corrupt and partial entries in a shared store', async () => {
    const { m, store } = memStore();
    setBruteForceStore(store as never);
    m.set('bf:corrupt', '{not json');
    expect(await getBruteForceState('corrupt')).toBeNull();
    expect((await checkBruteForce('corrupt')).allowed).toBe(true);
    m.set('bf:partial', JSON.stringify({ count: 'x' }));
    expect(await getBruteForceState('partial')).toEqual({ count: 0, firstAttemptAt: 0, lastAttemptAt: 0, lockedUntil: 0 });
    stopBruteForceCleanup();
  });

  it('locks out after maxAttempts and resets after the window, not during a lockout', async () => {
    const { store } = memStore();
    setBruteForceStore(store as never);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const cfg = { maxAttempts: 3, captchaThreshold: 2, windowMs: 1000, lockoutDurationMs: 5000, baseDelayMs: 100, maxDelayMs: 150 };
    let r = await recordFailedAttempt('u', cfg);
    expect(r).toMatchObject({ allowed: true, remainingAttempts: 2, requiresCaptcha: false, retryAfterMs: 100 });
    r = await recordFailedAttempt('u', cfg);
    expect(r).toMatchObject({ requiresCaptcha: true, retryAfterMs: 150 });
    r = await recordFailedAttempt('u', cfg);
    expect(r).toMatchObject({ allowed: false, lockedOut: true, lockoutEndsAt: 1_005_000, retryAfterMs: 5000 });
    // Window passed but lockout still active: still locked.
    now.mockReturnValue(1_002_000);
    expect((await checkBruteForce('u', cfg)).lockedOut).toBe(true);
    // Lockout over and window passed: entry is dropped.
    now.mockReturnValue(1_010_000);
    expect(await checkBruteForce('u', cfg)).toMatchObject({ allowed: true, remainingAttempts: 3 });
    expect((await getBruteForceState('u'))?.count).toBe(0);
    // A fresh failure after the window starts a new count.
    await recordFailedAttempt('v', cfg);
    now.mockReturnValue(1_020_000);
    expect((await recordFailedAttempt('v', cfg)).remainingAttempts).toBe(2);
    await clearFailedAttempts('v');
    expect(await getBruteForceState('v')).toBeNull();
  });
});

describe('reportBoundaryError', () => {
  it('posts the report with extra context, honouring user-context and stack settings', async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => { calls.push([u, init]); return new Response(''); });
    configureErrorBoundaryTelemetry({ endpoint: 'https://telemetry.example/e', includeUserContext: true, sanitizeStacks: false });
    const e = new Error('boom');
    e.stack = 'Error: boom\n    at render (/srv/app/page.js:10:5)';
    await reportBoundaryError(e, { route: '/p', userId: 'u1', componentStack: 'in Page', extra: 42 });
    expect(calls[0][0]).toBe('https://telemetry.example/e');
    const body = JSON.parse(String(calls[0][1].body));
    expect(body).toMatchObject({ name: 'Error', message: 'boom', route: '/p', userId: 'u1', componentStack: 'in Page', extra: 42 });
    expect(body.stack).toBe(e.stack);
  });

  it('omits the user id by default and strips line/column numbers from stacks', async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => { calls.push([u, init]); return new Response(''); });
    configureErrorBoundaryTelemetry({ endpoint: 'https://telemetry.example/e' });
    const e = new Error('boom');
    e.stack = 'Error: boom\n    at render (file:///srv/app/page.js:10:5)';
    await reportBoundaryError(e, { userId: 'u1' });
    const body = JSON.parse(String(calls[0][1].body));
    expect(body.userId).toBeUndefined();
    expect(body.stack).not.toMatch(/:10:5/);
    expect(body.stack).not.toContain('/srv/app');
  });

  it('keeps function names and drops plain server paths from sanitized stacks', async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => { calls.push([u, init]); return new Response(''); });
    configureErrorBoundaryTelemetry({ endpoint: 'https://telemetry.example/e' });
    const e = new Error('boom');
    e.stack = 'Error: boom\n    at render (/srv/app/secret/page.js:10:5)\n    at /srv/app/anon.js:1:2\n    at C:\\app\\x.js:3:4';
    await reportBoundaryError(e);
    const body = JSON.parse(String(calls[0][1].body));
    expect(body.stack).toBe('Error: boom\n    at render\n    at <anonymous>\n    at <anonymous>');
  });

  it('does nothing without an endpoint, skips by sample rate, and survives fetch failure', async () => {
    const f = vi.fn(async () => { throw new Error('offline'); });
    vi.stubGlobal('fetch', f);
    await reportBoundaryError(new Error('a'));
    expect(f).not.toHaveBeenCalled();
    configureErrorBoundaryTelemetry({ endpoint: 'https://t.example', sampleRate: 0 });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await reportBoundaryError(new Error('a'));
    expect(f).not.toHaveBeenCalled();
    configureErrorBoundaryTelemetry({ endpoint: 'https://t.example' });
    await expect(reportBoundaryError(new Error('a'))).resolves.toBeUndefined();
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('security warnings', () => {
  it('emits each unique warning once, as warn or error, with file and fix', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    emitSecurityWarning({ category: 'misc', severity: 'warn', message: 'm1', file: 'a.ts', fix: 'do x' });
    emitSecurityWarning({ category: 'misc', severity: 'warn', message: 'm1' });
    emitSecurityWarning({ category: 'misc', severity: 'error', message: 'm2' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('[pledgestack/security] m1 (a.ts)\n  Fix: do x');
    expect(error.mock.calls[0][0]).toBe('[pledgestack/security] m2');
  });

  it('is silent in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    emitSecurityWarning({ category: 'misc', severity: 'warn', message: 'prod' });
    checkSecurityPatterns({ csrfEnabled: false });
    expect(warn).not.toHaveBeenCalled();
  });

  it('checkSecurityPatterns warns about each insecure setting', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    checkSecurityPatterns({
      csrfEnabled: false, corsOrigin: '*', cspEnabled: false, cookieSecure: false,
      envVars: { API_KEY: 'short', SESSION_SECRET: 'a-long-enough-secret-value', NAME: 'x' },
    });
    const warned = warn.mock.calls.map((c) => String(c[0]));
    expect(warned.some((w) => w.includes('CSRF protection is disabled'))).toBe(true);
    expect(warned.some((w) => w.includes('CORS origin is set to "*"'))).toBe(true);
    expect(warned.some((w) => w.includes('Content-Security-Policy is disabled'))).toBe(true);
    expect(warned.some((w) => w.includes('not marked as Secure'))).toBe(true);
    const errors = error.mock.calls.map((c) => String(c[0]));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('API_KEY appears to have a weak value');
    warn.mockClear();
    checkSecurityPatterns({});
    expect(warn).not.toHaveBeenCalled();
  });
});
