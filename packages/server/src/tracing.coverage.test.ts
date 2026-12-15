import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  flushTraces, getCurrentSpan, getSpans, httpRequestAttributes, initTracing, isTracingEnabled, recordError, remoteParentSpan,
  runInSpanContext, setSpanAttribute, spanAttributeValue, spanTraceparent, startSpan, toOtlpExportRequest, tracingMiddleware,
  withSpan,
} from './tracing';

afterEach(() => {
  initTracing({ enabled: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('span attributes', () => {
  it('truncates, omits or keeps client IPs and filters URL query values', () => {
    initTracing({ enabled: true });
    expect(spanAttributeValue('http.client_ip', '203.0.113.9, 198.51.100.7')).not.toContain('203.0.113.9');
    expect(spanAttributeValue('n', 5)).toBe(5);
    expect(spanAttributeValue('http.url', 'https://x.example/p?token=abc&flag')).toBe('https://x.example/p?token=[filtered]&flag');
    expect(spanAttributeValue('http.url', 'https://x.example/p')).toBe('https://x.example/p');
    initTracing({ enabled: true, ip: 'omit' });
    expect(spanAttributeValue('ip', '203.0.113.9')).toBeUndefined();
    initTracing({ enabled: true, ip: 'full' });
    expect(spanAttributeValue('ip', '203.0.113.9')).toBe('203.0.113.9');
    initTracing({ enabled: true, scrub: false });
    expect(spanAttributeValue('http.url', 'https://x.example/?a=1')).toBe('https://x.example/?a=1');
  });

  it('httpRequestAttributes derives host, scheme and target', () => {
    expect(httpRequestAttributes('GET', 'https://a.example:8443/p/q?x=1', 200, 12)).toMatchObject({
      'http.host': 'a.example:8443', 'http.scheme': 'https', 'http.target': '/p/q', 'http.status_code': 200, 'http.duration_ms': 12,
    });
  });
});

describe('spans', () => {
  it('no-op spans when disabled or unsampled', () => {
    expect(isTracingEnabled()).toBe(false);
    const { span, end } = startSpan('x');
    end();
    expect(span.spanId).toBe('');
    expect(getSpans()).toEqual([]);
    initTracing({ enabled: true, sampleRate: 0.5 });
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    expect(startSpan('y').span.spanId).toBe('');
  });

  it('nests spans, records errors and attributes on the active span', () => {
    initTracing({ enabled: true, serviceName: 'svc' });
    runInSpanContext(() => {
      const outer = startSpan('outer', { 'http.method': 'GET' });
      expect(getCurrentSpan()).toBe(outer.span);
      const inner = startSpan('inner');
      expect(inner.span.traceId).toBe(outer.span.traceId);
      expect(inner.span.parentSpanId).toBe(outer.span.spanId);
      setSpanAttribute('k', 'v');
      setSpanAttribute('ip', '203.0.113.5');
      recordError(new Error('inner failed'));
      expect(inner.span.status).toBe('error');
      expect(inner.span.errorMessage).toBe('inner failed');
      inner.end(new Error('end failed'));
      expect(getCurrentSpan()).toBe(outer.span);
      outer.end();
      const fresh = startSpan('root', {}, null);
      expect(fresh.span.traceId).not.toBe(outer.span.traceId);
      fresh.end();
    });
    const spans = getSpans();
    expect(spans.map((s) => s.name)).toEqual(['inner', 'outer', 'root']);
    expect(spans[0].attributes.k).toBe('v');
    expect(spans[0].attributes['error.message']).toBe('end failed');
    expect(spans[1].status).toBe('ok');
    expect(spans[1].attributes['service.name']).toBe('svc');
  });

  it('withSpan ends sync, async and failing work and scopes the span', async () => {
    initTracing({ enabled: true });
    expect(withSpan('sync', {}, () => getCurrentSpan()?.name)).toBe('sync');
    expect(await withSpan('async', { 'db.system': 'sqlite' }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      return getCurrentSpan()?.name;
    })).toBe('async');
    expect(() => withSpan('throws', {}, () => { throw 'str'; })).toThrow('str');
    await expect(withSpan('rejects', {}, async () => { throw new Error('nope'); })).rejects.toThrow('nope');
    const byName = Object.fromEntries(getSpans().map((s) => [s.name, s]));
    expect(byName.sync.status).toBe('ok');
    expect(byName.async.status).toBe('ok');
    expect(byName.throws.status).toBe('error');
    expect(byName.throws.errorMessage).toBe('str');
    expect(byName.rejects.errorMessage).toBe('nope');
    expect(getCurrentSpan()).toBeNull();
  });

  it('traceparent round trip and remote parents', () => {
    initTracing({ enabled: true });
    expect(spanTraceparent(null)).toBeNull();
    const { span, end } = startSpan('a', {}, null);
    const tp = spanTraceparent(span)!;
    expect(tp).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    end();
    const remote = remoteParentSpan(tp)!;
    expect(remote.traceId).toBe(span.traceId);
    expect(remote.spanId).toBe(span.spanId);
    const child = startSpan('child', {}, remote);
    expect(child.span.traceId).toBe(span.traceId);
    child.end();
    expect(remoteParentSpan('garbage')).toBeNull();
    expect(remoteParentSpan(undefined)).toBeNull();
    const unsampled = remoteParentSpan(tp.replace(/-01$/, '-00'));
    expect(unsampled?.spanId).toBe('');
    expect(startSpan('x', {}, unsampled).span.spanId).toBe('');
  });
});

describe('export', () => {
  it('builds OTLP JSON with kinds, status and resource attributes', () => {
    initTracing({ enabled: true, serviceName: 'svc', attributes: { env: 'test' } });
    const req = toOtlpExportRequest([
      { name: 'h', startTime: 1, endTime: 2, attributes: { 'http.method': 'GET', n: 1, b: true }, status: 'ok', spanId: 's1', traceId: 't' },
      { name: 'd', startTime: 1, endTime: 2, attributes: { 'db.system': 'pg' }, status: 'error', errorMessage: 'bad', spanId: 's2', traceId: 't', parentSpanId: 's1' },
      { name: 'j', startTime: 1, endTime: 2, attributes: { 'messaging.operation': 'process' }, status: 'unset', spanId: 's3', traceId: 't' },
      { name: 'i', startTime: 1, endTime: 2, attributes: {}, status: 'unset', spanId: 's4', traceId: 't' },
    ]);
    const rs = req.resourceSpans[0];
    expect(rs.resource.attributes).toEqual([{ key: 'service.name', value: { stringValue: 'svc' } }, { key: 'env', value: { stringValue: 'test' } }]);
    const spans = rs.scopeSpans[0].spans;
    expect(spans.map((s) => s.kind)).toEqual([2, 3, 5, 1]);
    expect(spans[0].attributes).toEqual([
      { key: 'http.method', value: { stringValue: 'GET' } }, { key: 'n', value: { doubleValue: 1 } }, { key: 'b', value: { boolValue: true } },
    ]);
    expect(spans[1]).toMatchObject({ parentSpanId: 's1', status: { code: 2, message: 'bad' } });
    expect(spans[0].status).toEqual({ code: 1 });
    expect(spans[2].status).toEqual({ code: 0 });
    expect(spans[0].startTimeUnixNano).toBe('1000000');
  });

  it('flushes to a function exporter, console and OTLP endpoints', async () => {
    await flushTraces(); // disabled: no-op
    const fn = vi.fn(async () => {});
    initTracing({ enabled: true, exporter: fn });
    await flushTraces(); // nothing buffered
    expect(fn).not.toHaveBeenCalled();
    startSpan('a', {}, null).end();
    await flushTraces();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(getSpans()).toEqual([]);

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    initTracing({ enabled: true, exporter: async () => { throw new Error('exporter down'); } });
    startSpan('a', {}, null).end();
    await flushTraces();
    expect(error).toHaveBeenCalledWith('[pledgestack] Failed to export traces:', expect.any(Error));

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    initTracing({ enabled: true, exporter: 'console' });
    startSpan('ok-span', {}, null).end();
    startSpan('bad-span', {}, null).end(new Error('why'));
    await flushTraces();
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringMatching(/^\[trace\] ok-span \d+ms ok$/),
      expect.stringMatching(/^\[trace\] bad-span \d+ms error — why$/),
    ]);

    const calls: Array<[string, RequestInit]> = [];
    let status = 200;
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => { calls.push([u, init]); return new Response('', { status }); });
    initTracing({ enabled: true, exporter: 'otlp', endpoint: 'http://127.0.0.1:4318/v1/traces' });
    startSpan('o', {}, null).end();
    await flushTraces();
    expect(calls[0][0]).toBe('http://127.0.0.1:4318/v1/traces');
    expect(JSON.parse(String(calls[0][1].body)).resourceSpans[0].scopeSpans[0].spans[0].name).toBe('o');
    status = 500;
    startSpan('o2', {}, null).end();
    await flushTraces();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'));
    vi.stubGlobal('fetch', async () => { throw new Error('refused'); });
    startSpan('o3', {}, null).end();
    await flushTraces();
    expect(error.mock.calls.filter((c) => c[0] === '[pledgestack] Failed to export traces:')).toHaveLength(2);
  });

  it('tracingMiddleware wraps a request in a span with status and duration', async () => {
    const fn = vi.fn(async () => {});
    const mw = tracingMiddleware({ enabled: true, exporter: fn });
    expect(mw.name).toBe('pledgestack-tracing');
    runInSpanContext(() => {
      const { span, endSpan } = mw.onRequest({ method: 'GET', url: new URL('http://localhost/p?secret=1'), headers: {} });
      expect(span.name).toBe('HTTP GET /p');
      expect(span.attributes['http.url']).toBe('http://localhost/p?secret=[filtered]');
      endSpan(204);
      expect(span.attributes['http.status_code']).toBe(204);
      expect(typeof span.attributes['http.duration_ms']).toBe('number');
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
