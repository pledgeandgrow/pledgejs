import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyLoggingPrivacy, configureLogger, configureSlowRequestDetection, createRequestLogger, generateFlamegraph, generateWaterfall,
  getCurrentProfile, getErrorBuffer, getLoggerConfig, initErrorTracking, logCacheDecision, logger, profileRequest,
  recordRequestDuration, reportError, reportRequestError, requestForErrorReport, scrubErrorForLog, scrubForLog, startProfileSpan,
  withCacheLogging, type RouteProfile,
} from './observability';

let out: string[];
let err: string[];
beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => { out.push(String(s)); return true; }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((s: string) => { err.push(String(s)); return true; }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  configureLogger({});
  initErrorTracking({ type: 'none' });
});

const lastJson = (lines: string[]) => JSON.parse(lines[lines.length - 1]);

describe('logger formatting and redaction', () => {
  it('writes OTel JSON with redacted secrets, IPs truncated and user ids hidden', () => {
    configureLogger({ level: 'trace', otelCompatible: true });
    const circ: Record<string, unknown> = { name: 'loop' };
    circ.self = circ;
    const cause = new Error('inner');
    const e = new Error('outer', { cause });
    logger.info('hello', {
      password: 'p', apiToken: 't', ip: '203.0.113.77', userId: 'u1', nested: { arr: [1, 'x'], when: new Date('2026-01-01T00:00:00Z'), bad: new Date('x') },
      circ, e, level: 'fatal', message: 'override',
    });
    const entry = lastJson(out);
    expect(entry.Body).toBe('hello');
    expect(entry.SeverityText).toBe('INFO');
    const a = entry.Attributes;
    expect(a.password).toBe('[REDACTED]');
    expect(a.apiToken).toBe('[REDACTED]');
    expect(a.ip).not.toBe('203.0.113.77');
    expect(a.ip).toMatch(/^203\.0\.113\./);
    expect(a.userId).toBe('[REDACTED]');
    expect(a.nested).toEqual({ arr: [1, 'x'], when: '2026-01-01T00:00:00.000Z', bad: null });
    expect(a.circ.self).toBe('[Circular]');
    expect(a.e.message).toBe('outer');
    expect(a.e.cause.message).toBe('inner');
    expect(a.ctx_level).toBe('fatal');
    expect(a.ctx_message).toBe('override');
  });

  it('honours level filtering and routes error/fatal to stderr', () => {
    configureLogger({ level: 'warn' });
    logger.info('skip');
    logger.debug('skip');
    logger.trace('skip');
    expect(out).toHaveLength(0);
    logger.warn('w');
    logger.error('e');
    logger.fatal('f');
    expect(out).toHaveLength(1);
    expect(err).toHaveLength(2);
    expect(lastJson(err).SeverityText).toBe('FATAL');
  });

  it('pretty and plain JSON formats', () => {
    configureLogger({ otelCompatible: false, prettyPrint: true });
    logger.info('pretty', { k: 1 });
    expect(out[0]).toMatch(/INFO {2}pretty \{.*"k":1/);
    configureLogger({ otelCompatible: false, prettyPrint: false });
    logger.info('plain');
    expect(lastJson(out)).toMatchObject({ level: 'info', message: 'plain', service: 'pledgestack-app' });
  });

  it('omits IPs, or keeps them under unsafe.fullIpLogging; arrays and objects too', () => {
    configureLogger({});
    applyLoggingPrivacy({ logging: { ip: 'omit' } } as never);
    expect(getLoggerConfig().ip).toBe('omit');
    logger.info('x', { ip: '198.51.100.1', clientIp: ['1.2.3.4'] });
    expect(lastJson(out).Attributes.ip).toBeUndefined();
    applyLoggingPrivacy({ unsafe: { fullIpLogging: true } } as never);
    logger.info('x', { ip: '198.51.100.1' });
    expect(lastJson(out).Attributes.ip).toBe('198.51.100.1');
    applyLoggingPrivacy({});
    logger.info('x', { 'x-forwarded-for': ['10.1.2.3'], remoteAddress: { odd: true } });
    const a = lastJson(out).Attributes;
    expect(a['x-forwarded-for'][0]).not.toBe('10.1.2.3');
    expect(a.remoteAddress).toBe('[redacted]');
  });

  it('can turn off user-id redaction and text scrubbing', () => {
    configureLogger({ redactUserIdentifiers: false, scrubText: false });
    logger.info('mail bob@example.com', { email: 'bob@example.com' });
    const e = lastJson(out);
    expect(e.Body).toBe('mail bob@example.com');
    expect(e.Attributes.email).toBe('bob@example.com');
    expect(scrubForLog('a@b.example')).toBe('a@b.example');
    const er = new Error('x');
    expect(scrubErrorForLog(er)).toBe(er);
    configureLogger({});
    expect(scrubForLog('mail bob@example.com')).not.toContain('bob@example.com');
  });

  it('child, request loggers and withRequest carry context', () => {
    const rl = createRequestLogger({ requestId: 'r1', traceId: 't1', method: 'GET', path: '/p' });
    rl.info('in request');
    expect(lastJson(out).Attributes).toMatchObject({ requestId: 'r1', traceId: 't1', 'http.method': 'GET', 'http.target': '/p' });
    logger.child({ a: 1 }).withRequest({ b: 2 }, () => logger.warn('scoped'));
    expect(lastJson(out).Attributes).toMatchObject({ b: 2, a: 1 });
  });
});

describe('error reports', () => {
  it('requestForErrorReport keeps only safe and allowlisted request data', () => {
    const r = requestForErrorReport({
      method: 'post',
      url: '/pay?card=4111&step=2&step=3',
      headers: { authorization: 'Bearer x', cookie: 'sid=1', 'user-agent': 'ua', 'x-skip': undefined },
      cookies: { sid: 's', theme: 'dark' },
      body: '{"amount":5,"cvv":"123"}',
    }, { query: ['step'], cookies: ['theme'], body: ['amount'] });
    expect(r).toEqual({
      method: 'POST',
      path: '/pay',
      query: { card: '[filtered]', step: '2' },
      headers: { 'user-agent': 'ua' },
      cookies: { theme: 'dark' },
      body: { amount: 5 },
    });
    const h = new Headers({ authorization: 'x', accept: 'a' });
    expect(requestForErrorReport({ headers: h }, { headers: ['authorization'] }).headers).toEqual({ authorization: 'x', accept: 'a' });
    expect(requestForErrorReport({ body: 'a=1&b=2' }, { body: ['b'] }).body).toEqual({ b: '2' });
    expect(requestForErrorReport({ body: new TextEncoder().encode('{"b":3}') }, { body: ['b'] }).body).toEqual({ b: 3 });
    expect(requestForErrorReport({ body: new URLSearchParams('b=4') }, { body: ['b'] }).body).toEqual({ b: '4' });
    expect(requestForErrorReport({ body: [1, 2] }, { body: ['b'] }).body).toBeUndefined();
    expect(requestForErrorReport({ body: { c: 1 } }, { body: ['b'] }).body).toBeUndefined();
    expect(requestForErrorReport({ cookies: { sid: 'x' } }, { cookies: ['other'] }).cookies).toBeUndefined();
  });

  it('is a no-op without a tracker; custom tracker gets a scrubbed error and reduced context', async () => {
    await reportError(new Error('ignored'));
    const before = getErrorBuffer().length;
    const reportFn = vi.fn(async () => {});
    initErrorTracking({ type: 'custom', reportFn, allow: { cookies: ['theme'] } });
    await reportError(new Error('failed for bob@example.com'), {
      body: 'secret', cookies: 'x', route: '/r',
      headers: { authorization: 'b', accept: 'a' },
      request: { method: 'GET', url: '/x?q=1', cookies: { theme: 'dark', sid: 'z' } },
    }, 'warning');
    expect(reportFn).toHaveBeenCalledTimes(1);
    const [errArg, ctx] = reportFn.mock.calls[0] as unknown as [Error, Record<string, any>];
    expect(errArg.message).not.toContain('bob@example.com');
    expect(ctx.body).toBeUndefined();
    expect(ctx.cookies).toBeUndefined();
    expect(ctx.route).toBe('/r');
    expect(ctx.headers).toEqual({ accept: 'a' });
    expect(ctx.request).toMatchObject({ method: 'GET', path: '/x', query: { q: '[filtered]' }, cookies: { theme: 'dark' } });
    const buf = getErrorBuffer();
    expect(buf.length).toBe(before + 1);
    expect(buf[buf.length - 1].level).toBe('warning');
  });

  it('reportRequestError wraps non-errors and swallows reporter failures', async () => {
    await reportRequestError('ignored', {});
    const reportFn = vi.fn(async () => { throw new Error('tracker down'); });
    initErrorTracking({ type: 'custom', reportFn });
    await expect(reportRequestError('plain string', { method: 'GET', url: '/a' })).resolves.toBeUndefined();
    expect((reportFn.mock.calls[0] as unknown as [Error])[0].message).toBe('plain string');
  });

  it('honours sampleRate 0', async () => {
    const reportFn = vi.fn(async () => {});
    initErrorTracking({ type: 'custom', reportFn, sampleRate: 0 });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await reportError(new Error('x'));
    expect(reportFn).not.toHaveBeenCalled();
  });

  it('sends a Sentry envelope with the key in X-Sentry-Auth', async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => { calls.push([u, init]); return new Response(''); });
    initErrorTracking({ type: 'sentry', dsn: 'https://pubkey@sentry.example/42', release: '1.0' });
    await reportError(new Error('boom'));
    expect(calls[0][0]).toBe('https://sentry.example/api/42/envelope/');
    const headers = calls[0][1].headers as Record<string, string>;
    expect(headers['X-Sentry-Auth']).toContain('sentry_key=pubkey');
    const lines = String(calls[0][1].body).split('\n');
    expect(lines).toHaveLength(3);
    const event = JSON.parse(lines[2]);
    expect(event.exception.values[0]).toMatchObject({ type: 'Error', value: 'boom' });
    expect(event.release).toBe('1.0');
    expect(String(calls[0][1].body)).not.toContain('pubkey@');
    expect(Array.isArray(event.exception.values[0].stacktrace.frames)).toBe(true);
  });

  it('skips Sentry without a usable DSN and logs fetch failures', async () => {
    const f = vi.fn(async () => { throw new Error('offline'); });
    vi.stubGlobal('fetch', f);
    initErrorTracking({ type: 'sentry' });
    await reportError(new Error('a'));
    initErrorTracking({ type: 'sentry', dsn: 'not a url' });
    await reportError(new Error('a'));
    initErrorTracking({ type: 'sentry', dsn: 'https://sentry.example/42' });
    await reportError(new Error('a'));
    expect(f).not.toHaveBeenCalled();
    initErrorTracking({ type: 'sentry', dsn: 'https://k@sentry.example/1' });
    const e = new Error('a');
    e.stack = 'Error: a\n    at fn (file.js:10:5)\n    garbage';
    await reportError(e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err.join('')).toContain('Failed to report to Sentry');
  });

  it('sends Bugsnag events with parsed stack frames', async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => { calls.push([u, init]); return new Response(''); });
    initErrorTracking({ type: 'bugsnag' });
    await reportError(new Error('x'));
    expect(calls).toHaveLength(0);
    initErrorTracking({ type: 'bugsnag', apiKey: 'bk', environment: 'staging' });
    const e = new TypeError('bad');
    e.stack = 'TypeError: bad\n    at run (/app/x.js:3:7)\n    weird line';
    await reportError(e);
    expect(calls[0][0]).toBe('https://notify.bugsnag.com');
    const body = JSON.parse(String(calls[0][1].body));
    expect(body.events[0].exceptions[0]).toMatchObject({ errorClass: 'TypeError', message: 'bad' });
    expect(body.events[0].exceptions[0].stacktrace).toEqual([
      { filename: '/app/x.js', lineno: 3, function: 'run' },
      { filename: 'unknown', lineno: 0, function: 'anonymous' },
    ]);
    expect(body.events[0].app.releaseStage).toBe('staging');
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    await reportError(new Error('y'));
    expect(err.join('')).toContain('Failed to report to Bugsnag');
  });
});

describe('slow requests and cache logging', () => {
  it('logs only requests over the threshold, with route and stack', () => {
    configureSlowRequestDetection({ thresholdMs: 100, includeStack: true, logRoute: true });
    recordRequestDuration('GET', '/fast', 200, 5);
    expect(out).toHaveLength(0);
    recordRequestDuration('GET', '/slow', 200, 150, '/slow/:id');
    const a = lastJson(out).Attributes;
    expect(a['http.route']).toBe('/slow/:id');
    expect(a.slow).toBe(true);
    expect(typeof a.stack).toBe('string');
    configureSlowRequestDetection({ includeStack: false, logRoute: false });
    recordRequestDuration('GET', '/slow', 200, 150, '/slow/:id');
    expect(lastJson(out).Attributes['http.route']).toBeUndefined();
    configureSlowRequestDetection({ thresholdMs: 1000, includeStack: true, logRoute: true });
  });

  it('logs cache decisions at debug only', async () => {
    logCacheDecision({ decision: 'hit', key: 'k' });
    expect(out).toHaveLength(0);
    configureLogger({ level: 'debug' });
    expect(await withCacheLogging('k1', async () => 7, { ttl: 5 })).toBe(7);
    expect(lastJson(out).Attributes).toMatchObject({ 'cache.decision': 'hit', 'cache.key': 'k1', 'cache.ttl': 5 });
    await expect(withCacheLogging('k2', async () => { throw new Error('miss'); })).rejects.toThrow('miss');
    expect(lastJson(out).Attributes['cache.decision']).toBe('miss');
  });
});

describe('profiler', () => {
  it('accumulates span timings per category for sync and async handlers', async () => {
    configureLogger({ level: 'debug' });
    expect(getCurrentProfile()).toBeNull();
    let captured: RouteProfile | null = null;
    const r = profileRequest('/p', 'GET', () => {
      captured = getCurrentProfile();
      for (const c of ['render', 'data', 'middleware', 'route'] as const) startProfileSpan(c, c).end();
      startProfileSpan('c1', 'cache', { decision: 'hit' }).end();
      startProfileSpan('c2', 'cache', { decision: 'miss' }).end();
      return 42;
    });
    expect(r).toBe(42);
    const p = captured as unknown as RouteProfile;
    expect(p.spans).toHaveLength(6);
    expect(p.cacheHits).toBe(1);
    expect(p.cacheMisses).toBe(1);
    expect(lastJson(out).Attributes).toMatchObject({ route: '/p', spanCount: 6 });
    const flame = generateFlamegraph({ ...p, totalDuration: Math.max(p.totalDuration, 1) });
    expect(flame).toContain('Flamegraph: GET /p');
    expect(flame).toContain('Cache: 1 hits, 1 misses');
    const water = generateWaterfall(p);
    expect(water).toContain('Waterfall: GET /p');
    expect(water).toContain('c1');
    expect(water).not.toContain(' render ');

    const asyncResult = await profileRequest('/a', 'POST', async () => {
      await new Promise((res) => setTimeout(res, 2));
      startProfileSpan('d', 'data').end();
      return 'done';
    });
    expect(asyncResult).toBe('done');
    await new Promise((res) => setTimeout(res, 0));
    expect(lastJson(out).Attributes).toMatchObject({ route: '/a', method: 'POST', spanCount: 1 });
    // A span ended outside a profile is harmless.
    startProfileSpan('loose', 'data').end();
  });
});
