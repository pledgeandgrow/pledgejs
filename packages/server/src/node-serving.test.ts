/** The Node server's HTTP behaviour: compression, ranges, limits, readiness, metrics. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { utimesSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { EL, serve, testApp, type Running, type TestApp } from '../../../test/app';
import { compressStream, isCompressibleType, negotiateEncoding } from './http-encoding';
import { parseRange } from './http-range';
import { addReadinessCheck } from './readiness';

const long = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n');
let app: TestApp;
let site: Running;

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  app = testApp({
    'app/page.tsx': `${EL}export default () => el('main', { children: ${JSON.stringify(long)} });`,
    'app/api/list/route.ts': `export const GET = () => Response.json(Array.from({ length: 300 }, (_, i) => ({ id: i, name: 'item ' + i })), { headers: { etag: '"v1"' } });`,
    'app/api/small/route.ts': 'export const GET = () => Response.json({ ok: 1 });',
    'app/api/image/route.ts': "export const GET = () => new Response(new Uint8Array(5000), { headers: { 'content-type': 'image/png' } });",
    'app/api/events/route.ts': `export const GET = () => new Response(new ReadableStream({ start(c) { const e = new TextEncoder(); c.enqueue(e.encode('data: 1\\n\\n')); setTimeout(() => { c.enqueue(e.encode('data: 2\\n\\n')); c.close(); }, 20); } }), { headers: { 'content-type': 'text/event-stream' } });`,
    'app/api/log/route.ts': `export const GET = () => new Response(new ReadableStream({ async start(c) { const e = new TextEncoder(); for (let i = 0; i < 5; i++) { c.enqueue(e.encode('row ' + i + '\\n')); await new Promise((r) => setTimeout(r, 5)); } c.close(); } }), { headers: { 'content-type': 'text/csv' } });`,
    'app/api/slow/route.ts': `export const GET = (req) => new Promise((resolve) => { const t = setTimeout(() => resolve(Response.json({ done: true })), 400); req.signal.addEventListener('abort', () => { clearTimeout(t); globalThis.__aborted = (globalThis.__aborted ?? 0) + 1; resolve(Response.json({})); }); });`,
    'app/api/echo/route.ts': 'export const POST = async (req) => Response.json({ size: (await req.arrayBuffer()).byteLength });',
    'public/clip.mp4': Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
    'public/data.txt': long,
    'public/tiny.txt': 'tiny',
  });
  site = await serve(app);
});
afterAll(async () => {
  await site.close();
  app.remove();
  vi.restoreAllMocks();
});
afterEach(() => { delete process.env.PLEDGE_MAX_BODY_SIZE; });

describe('compression', () => {
  it('follows the weights in Accept-Encoding', () => {
    expect(negotiateEncoding('gzip, deflate, br')).toBe('br');
    expect(negotiateEncoding('gzip;q=1, br;q=0.5')).toBe('gzip');
    expect(negotiateEncoding('br;q=0, gzip;q=0')).toBeNull();
    expect(negotiateEncoding('*')).toBe('br');
    expect(negotiateEncoding('identity')).toBeNull();
    expect(negotiateEncoding(undefined)).toBeNull();
  });

  it('knows which types gain from it', () => {
    for (const t of ['text/html; charset=utf-8', 'application/json', 'image/svg+xml', 'application/rss+xml', 'text/csv']) expect(isCompressibleType(t), t).toBe(true);
    for (const t of ['image/png', 'video/mp4', 'text/event-stream', 'application/zip', undefined]) expect(isCompressibleType(t), String(t)).toBe(false);
  });

  it('pages go out as brotli, with gzip and plain for others, and always vary', async () => {
    const plain = await site.send('/');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers.vary).toMatch(/accept-encoding/i);
    const br = await site.send('/', { headers: { 'accept-encoding': 'gzip, br' } });
    expect(br.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(br.bytes).toString()).toBe(plain.text);
    expect(br.bytes.length).toBeLessThan(plain.bytes.length / 2);
    const gz = await site.send('/', { headers: { 'accept-encoding': 'gzip, br;q=0' } });
    expect(gunzipSync(gz.bytes).toString()).toBe(plain.text);
  });

  it('API answers are compressed too, and a strong ETag becomes weak', async () => {
    const res = await site.send('/api/list', { headers: { 'accept-encoding': 'br' } });
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers.etag).toBe('W/"v1"');
    expect(JSON.parse(brotliDecompressSync(res.bytes).toString())).toHaveLength(300);
    expect(Number(res.headers['content-length'])).toBe(res.bytes.length);
  });

  it('small answers, images and event streams are left alone', async () => {
    for (const path of ['/api/small', '/api/image', '/api/events']) {
      expect((await site.send(path, { headers: { 'accept-encoding': 'gzip, br' } })).headers['content-encoding'], path).toBeUndefined();
    }
  });

  it('a streamed answer is compressed as it goes: each part can be read when it arrives', async () => {
    const res = await site.send('/api/log', { headers: { 'accept-encoding': 'gzip' } });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(res.bytes).toString()).toBe('row 0\nrow 1\nrow 2\nrow 3\nrow 4\n');

    let send!: (s: string) => void;
    const source = new ReadableStream<Uint8Array>({ start(c) { send = (s) => c.enqueue(new TextEncoder().encode(s)); } });
    const { createGunzip } = await import('node:zlib');
    const unzip = createGunzip();
    let seen = '';
    unzip.on('data', (d: Buffer) => { seen += d.toString(); });
    const reader = compressStream(source, 'gzip').getReader();
    send('first part');
    void (async () => { for (let r = await reader.read(); !r.done; r = await reader.read()) unzip.write(r.value); })();
    await vi.waitFor(() => expect(seen).toBe('first part'));
    send(', second');
    await vi.waitFor(() => expect(seen).toBe('first part, second'));
    await reader.cancel();
  });

  it('files in public/ are compressed once and kept', async () => {
    const br = await site.send('/data.txt', { headers: { 'accept-encoding': 'br' } });
    expect(brotliDecompressSync(br.bytes).toString()).toBe(long);
    expect(br.headers.vary).toMatch(/accept-encoding/i);
    expect((await site.send('/data.txt', { headers: { 'accept-encoding': 'gzip' } })).headers['content-encoding']).toBe('gzip');
    expect((await site.send('/tiny.txt', { headers: { 'accept-encoding': 'br' } })).headers['content-encoding']).toBeUndefined();
    expect((await site.send('/clip.mp4', { headers: { 'accept-encoding': 'br' } })).headers['content-encoding']).toBeUndefined();
    app.put('public/data.txt', `${long}\nchanged`);
    expect(brotliDecompressSync((await site.send('/data.txt', { headers: { 'accept-encoding': 'br' } })).bytes).toString()).toMatch(/changed$/);
  });
});

describe('byte ranges', () => {
  it('reads the header', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
    expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable');
    for (const bad of ['bytes=9-3', 'bytes=0-1,5-6', 'items=0-1', 'bytes=-', undefined]) expect(parseRange(bad, 100), String(bad)).toBeNull();
  });

  it('a video can be sought: 206 with the bytes asked for', async () => {
    const res = await site.send('/clip.mp4', { headers: { range: 'bytes=10-19' } });
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe('bytes 10-19/256');
    expect([...res.bytes]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect((await site.send('/clip.mp4')).headers['accept-ranges']).toBe('bytes');
    const past = await site.send('/clip.mp4', { headers: { range: 'bytes=999-' } });
    expect([past.status, past.headers['content-range']]).toEqual([416, 'bytes */256']);
  });

  it('a range of another version of the file is not used', async () => {
    const modified = (await site.send('/clip.mp4')).headers['last-modified'] as string;
    expect((await site.send('/clip.mp4', { headers: { range: 'bytes=0-1', 'if-range': modified } })).status).toBe(206);
    expect((await site.send('/clip.mp4', { headers: { range: 'bytes=0-1', 'if-range': new Date(0).toUTCString() } })).status).toBe(200);
  });

  it('a file saved in the last half millisecond of a second is still that file', async () => {
    const file = join(app.config.rootDir, 'public/clip.mp4');
    utimesSync(file, 1_700_000_000.9997, 1_700_000_000.9997);
    const modified = (await site.send('/clip.mp4')).headers['last-modified'] as string;
    expect(modified).toBe(new Date(1_700_000_001_000).toUTCString());
    expect((await site.send('/clip.mp4', { headers: { range: 'bytes=0-1', 'if-range': modified } })).status).toBe(206);
  });

  it('If-Modified-Since answers 304, unless an ETag says otherwise', async () => {
    const modified = (await site.send('/clip.mp4')).headers['last-modified'] as string;
    expect((await site.send('/clip.mp4', { headers: { 'if-modified-since': modified } })).status).toBe(304);
    expect((await site.send('/clip.mp4', { headers: { 'if-modified-since': modified, 'if-none-match': '"other"' } })).status).toBe(200);
  });
});

describe('limits', () => {
  it('a body over the limit gets its 413, sent with a length or in chunks', async () => {
    process.env.PLEDGE_MAX_BODY_SIZE = '2000';
    const body = Buffer.alloc(300_000, 'x');
    const declared = await site.send('/api/echo', { method: 'POST', headers: { 'content-length': String(body.length) }, body });
    expect(declared.status).toBe(413);
    expect(declared.text).toContain('2000 bytes');
    expect((await site.send('/api/echo', { method: 'POST', headers: { 'transfer-encoding': 'chunked' }, body })).status).toBe(413);
    expect((await site.send('/api/echo', { method: 'POST', body: 'ok' })).text).toBe('{"size":2}');
  });

  it('a refused upload that is still being sent gets the whole answer, and no reset', async () => {
    process.env.PLEDGE_MAX_BODY_SIZE = '2000';
    const { port } = site;
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    let failed: Error | undefined;
    let hungUp = false;
    socket.on('end', () => { hungUp = true; });
    socket.on('data', (d) => { answer += d.toString(); });
    socket.on('error', (e) => { failed = e; });
    const closed = new Promise((r) => socket.once('close', r));
    const part = Buffer.alloc(20_000, 'x');
    socket.write(`POST /api/echo HTTP/1.1\r\nhost: localhost:${port}\r\ncontent-length: ${part.length * 10}\r\n\r\n`);
    for (let i = 0; i < 10; i++) {
      socket.write(part);
      await new Promise((r) => setTimeout(r, 30));
      // The reason is there long before the upload ends, and the server still
      // listens: hanging up here is what resets a fast upload.
      if (i === 5) {
        expect(answer).toMatch(/^HTTP\/1\.1 413[\s\S]*2000 bytes/);
        expect(hungUp).toBe(false);
      }
    }
    await closed;
    expect(failed).toBeUndefined();
  });

  it('over the in-flight limit the excess gets 503 at once; probes still answer, and it recovers', async () => {
    process.env.PLEDGE_MAX_INFLIGHT = '3';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const busy = await serve(app);
    delete process.env.PLEDGE_MAX_INFLIGHT;
    try {
      const first = Array.from({ length: 3 }, () => busy.send('/api/slow'));
      await new Promise((r) => setTimeout(r, 120));
      const t = performance.now();
      const refused = await Promise.all(Array.from({ length: 4 }, () => busy.send('/api/small')));
      expect(performance.now() - t).toBeLessThan(250);
      expect(refused.map((r) => r.status)).toEqual([503, 503, 503, 503]);
      expect(refused[0].headers['retry-after']).toBe('2');
      expect((await busy.send('/health')).status).toBe(200);
      expect((await busy.send('/ready')).status).toBe(200);
      expect((await busy.send('/tiny.txt')).status).toBe(200);
      expect((await Promise.all(first)).map((r) => r.status)).toEqual([200, 200, 200]);
      expect((await busy.send('/api/small')).status).toBe(200);
      expect(warn.mock.calls.filter(([m]) => String(m).includes('overloaded'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
      await busy.close();
    }
  });

  it('a visitor who leaves aborts req.signal in the route handler, without an error in the log', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = globalThis as { __aborted?: number };
    g.__aborted = 0;
    const socket = connect(site.port, '127.0.0.1');
    socket.write('GET /api/slow HTTP/1.1\r\nHost: x\r\n\r\n');
    await new Promise((r) => setTimeout(r, 100));
    socket.destroy();
    await vi.waitFor(() => expect(g.__aborted).toBe(1));
    // An upload cut off half-way is not an error of the app either.
    const upload = connect(site.port, '127.0.0.1');
    upload.write('POST /api/echo HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\npart');
    await new Promise((r) => setTimeout(r, 50));
    upload.destroy();
    await new Promise((r) => setTimeout(r, 50));
    expect(errors.mock.calls).toEqual([]);
    errors.mockRestore();
  });
});

describe('probes and metrics', () => {
  it('/ready is 503 while a registered check fails, and names it', async () => {
    let up = false;
    const remove = addReadinessCheck('database', () => up);
    try {
      const down = await site.send('/ready');
      expect([down.status, JSON.parse(down.text)]).toEqual([503, { status: 'not-ready', failed: ['database'] }]);
      expect((await site.send('/health')).status).toBe(200);
      up = true;
      await new Promise((r) => setTimeout(r, 1050));
      expect((await site.send('/ready')).status).toBe(200);
    } finally {
      remove();
    }
    expect(() => addReadinessCheck('bad name', () => true)).toThrow(/not a valid name/);
  });

  it('/metrics is the Prometheus text format: one TYPE line per metric, totals that only grow', async () => {
    process.env.PLEDGE_METRICS_TOKEN = 'token-for-this-test';
    try {
      const auth = { authorization: 'Bearer token-for-this-test' };
      await site.send('/api/small');
      const res = await site.send('/metrics', { headers: auth });
      expect(res.headers['content-type']).toBe('text/plain; version=0.0.4; charset=utf-8');
      expect(res.headers['cache-control']).toBe('no-store');
      const lines = res.text.split('\n');
      expect(lines.at(-1)).toBe('');
      const types = lines.filter((l) => l.startsWith('# TYPE')).map((l) => l.split(' ')[2]);
      expect(new Set(types).size).toBe(types.length);
      for (const line of lines.filter((l) => l && !l.startsWith('#'))) expect(line).toMatch(/^[a-zA-Z_:][\w:]*(?:\{(?:[a-zA-Z_]\w*="(?:[^"\\]|\\.)*",?)+\})? -?[\d.e+]+$/);
      expect(res.text).toMatch(/http_request_latency_ms_bucket\{method="GET",path="\/api\/small",le="\+Inf"\} \d+/);
      expect(res.text).toMatch(/http_requests_in_flight 0/);
      expect(JSON.parse((await site.send('/metrics', { headers: { ...auth, accept: 'application/json' } })).text).gauges).toHaveProperty('process_resident_memory_bytes');
    } finally {
      delete process.env.PLEDGE_METRICS_TOKEN;
    }
  });
});
