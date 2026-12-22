/**
 * Coverage for small server modules with little direct testing:
 * request-id, response (PledgeResponse), maintenance and og-image.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { html } from 'pledgestack-shared';

vi.mock('./og-response', async (original) => ({ ...(await original<typeof import('./og-response')>()), rasterizeSvgToPng: vi.fn(async () => null) }));

import {
  REQUEST_ID_HEADER, fetchWithRequestId, generateRequestId, getRequestId, requestIdMiddleware, resolveRequestId, withRequestId,
} from './request-id';
import { PledgeResponse, streamFromAsync } from './response';
import {
  MAINTENANCE_FILE_NAME, createMaintenanceGate, isMaintenanceExempt, maintenanceFilePath, maintenanceResponse, readMaintenanceFile,
} from './maintenance';
import { tryServeOgImage } from './og-image';
import { rasterizeSvgToPng } from './og-response';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'pledge-small-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('request-id', () => {
  it('accepts a safe incoming id and replaces unsafe ones', () => {
    expect(resolveRequestId({ 'x-request-id': 'abc-123_X' })).toBe('abc-123_X');
    expect(resolveRequestId({ 'X-Request-Id': 'upper' })).toBe('upper');
    const injected = resolveRequestId({ 'x-request-id': 'a\r\nSet-Cookie: x=1' });
    expect(injected).not.toContain('\n');
    expect(injected).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId({ 'x-request-id': 'x'.repeat(129) })).toMatch(/^[0-9a-f-]{36}$/);
    expect(generateRequestId()).not.toBe(generateRequestId());
  });

  it('scopes the id to the async context', async () => {
    expect(getRequestId()).toBeUndefined();
    const seen = await withRequestId('req-1', async () => {
      await new Promise((r) => setTimeout(r, 1));
      return getRequestId();
    });
    expect(seen).toBe('req-1');
    expect(getRequestId()).toBeUndefined();
  });

  it('middleware resolves the id and adds the response header', () => {
    const mw = requestIdMiddleware();
    expect(mw.name).toBe('pledgestack-request-id');
    const { requestId } = mw.onRequest({ headers: { 'x-request-id': 'given' } });
    expect(requestId).toBe('given');
    expect(mw.onResponse(requestId, { a: 'b' })).toEqual({ a: 'b', [REQUEST_ID_HEADER]: 'given' });
  });

  it('fetchWithRequestId propagates the id without overriding an explicit header', async () => {
    const calls: Array<{ url: unknown; init: RequestInit }> = [];
    vi.stubGlobal('fetch', async (url: unknown, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('ok');
    });
    await fetchWithRequestId('http://127.0.0.1/x');
    expect(new Headers(calls[0].init.headers).has(REQUEST_ID_HEADER)).toBe(false);
    await withRequestId('ctx-id', () => fetchWithRequestId('http://127.0.0.1/y', { headers: { a: '1' } }));
    expect(new Headers(calls[1].init.headers).get(REQUEST_ID_HEADER)).toBe('ctx-id');
    expect(new Headers(calls[1].init.headers).get('a')).toBe('1');
    await withRequestId('ctx-id', () => fetchWithRequestId('http://127.0.0.1/z', { headers: { [REQUEST_ID_HEADER]: 'mine' } }));
    expect(new Headers(calls[2].init.headers).get(REQUEST_ID_HEADER)).toBe('mine');
  });
});

describe('PledgeResponse', () => {
  it('builds json/text/error/noContent responses', async () => {
    const j = PledgeResponse.json({ a: 1 }, 201);
    expect(j.status).toBe(201);
    expect(j.headers['Content-Type']).toBe('application/json');
    expect(j.body).toBe('{"a":1}');
    expect(PledgeResponse.text('hi').headers['Content-Type']).toBe('text/plain; charset=utf-8');
    expect(PledgeResponse.error('boom', 418)).toMatchObject({ status: 418, body: '{"error":"boom"}' });
    expect(PledgeResponse.error('x').status).toBe(500);
    expect(PledgeResponse.noContent()).toMatchObject({ status: 204, body: null });
    const web = PledgeResponse.json({ ok: true }).toWebResponse();
    expect(web.status).toBe(200);
    expect(await web.json()).toEqual({ ok: true });
  });

  it('redirects only to same-origin paths', () => {
    expect(PledgeResponse.redirect('/login')).toMatchObject({ status: 307, headers: { Location: '/login' } });
    expect(PledgeResponse.permanentRedirect('/new').status).toBe(308);
    expect(() => PledgeResponse.redirect('https://evil.example' as never)).toThrow();
    expect(() => PledgeResponse.redirect('//evil.example' as never)).toThrow();
  });

  it('rewrite and next produce middleware results', () => {
    expect(PledgeResponse.rewrite('/other')).toEqual({ rewrite: '/other' });
    expect(PledgeResponse.next({ 'x-a': '1' })).toEqual({ next: true, headers: { 'x-a': '1' } });
  });

  it('html requires SafeHtml', () => {
    const name = '<script>';
    const r = PledgeResponse.html(html`<p>${name}</p>`);
    expect(r.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(r.body).toBe('<p>&lt;script&gt;</p>');
    expect(() => PledgeResponse.html('<p>raw</p>' as never)).toThrow();
  });

  it('streams async generators, including errors', async () => {
    const s = PledgeResponse.stream(streamFromAsync(async function* () {
      yield 'data: a\n\n';
      yield 'data: b\n\n';
    }), { status: 202, headers: { 'Content-Type': 'text/event-stream' } });
    expect(s.status).toBe(202);
    expect(s.headers['Content-Type']).toBe('text/event-stream');
    expect(s.headers['Transfer-Encoding']).toBe('chunked');
    expect(await new Response(s.body).text()).toBe('data: a\n\ndata: b\n\n');
    const d = PledgeResponse.stream(new ReadableStream());
    expect(d.status).toBe(200);
    expect(d.headers['Content-Type']).toBe('text/plain; charset=utf-8');
    const failing = streamFromAsync(async function* () {
      yield 'x';
      throw new Error('gen failed');
    });
    await expect(new Response(failing).text()).rejects.toThrow('gen failed');
  });
});

describe('maintenance', () => {
  it('resolves the file path from env or rootDir', () => {
    expect(maintenanceFilePath('/root', {})).toBe(join('/root', MAINTENANCE_FILE_NAME));
    expect(maintenanceFilePath('/root', { PLEDGE_MAINTENANCE_FILE: '/vol/m.json' })).toBe('/vol/m.json');
  });

  it('reads and sanitizes the maintenance file', () => {
    const d = tmp();
    const p = join(d, 'm.json');
    expect(readMaintenanceFile(p)).toBeNull();
    writeFileSync(p, JSON.stringify({ message: 'x'.repeat(600), since: '2026-01-01', retryAfter: 61.7 }));
    expect(readMaintenanceFile(p)).toEqual({ message: 'x'.repeat(500), since: '2026-01-01', retryAfter: 61 });
    writeFileSync(p, JSON.stringify({ message: 5, retryAfter: -1 }));
    expect(readMaintenanceFile(p)).toEqual({});
    writeFileSync(p, 'not json');
    expect(readMaintenanceFile(p)).toEqual({});
  });

  it('gate caches checks and follows file changes', () => {
    const d = tmp();
    let t = 0;
    const gate = createMaintenanceGate(d, { env: {}, cacheMs: 1000, now: () => t });
    expect(gate.path).toBe(join(d, MAINTENANCE_FILE_NAME));
    expect(gate.check()).toBeNull();
    writeFileSync(gate.path, JSON.stringify({ message: 'brb' }));
    t = 500;
    expect(gate.check()).toBeNull(); // cached
    t = 1500;
    expect(gate.check()).toEqual({ message: 'brb' });
    writeFileSync(gate.path, JSON.stringify({ message: 'later' }));
    utimesSync(gate.path, new Date(), new Date(Date.now() + 5000));
    t = 3000;
    expect(gate.check()).toEqual({ message: 'later' });
    rmSync(gate.path);
    t = 5000;
    expect(gate.check()).toBeNull();
  });

  it('PLEDGE_MAINTENANCE=1 forces maintenance on', () => {
    const gate = createMaintenanceGate(tmp(), { env: { PLEDGE_MAINTENANCE: '1', PLEDGE_MAINTENANCE_MESSAGE: 'env says' } });
    expect(gate.check()).toEqual({ message: 'env says' });
  });

  it('exempts probes and escapes the message', () => {
    expect(isMaintenanceExempt('/health')).toBe(true);
    expect(isMaintenanceExempt('/ready')).toBe(true);
    expect(isMaintenanceExempt('/')).toBe(false);
    const r = maintenanceResponse({ message: '<img src=x onerror=alert(1)>', retryAfter: 60 });
    expect(r.status).toBe(503);
    expect(r.headers['Retry-After']).toBe('60');
    expect(r.body).toContain('&lt;img');
    expect(r.body).not.toContain('<img');
    const def = maintenanceResponse({});
    expect(def.headers['Retry-After']).toBe('300');
    expect(def.body).toContain('We are doing some maintenance');
  });
});

describe('tryServeOgImage', () => {
  const OgComponent = ({ params }: { params: Record<string, string> }) => `Post ${params.slug ?? 'home'}`;
  const loader = (mod: unknown) => ({ load: vi.fn(async () => mod) }) as never;
  const routes = [
    { pattern: '/', opengraphImageFilePath: '/app/opengraph-image.tsx' },
    { pattern: '/blog/:slug', opengraphImageFilePath: '/app/blog/[slug]/opengraph-image.tsx', twitterImageFilePath: '/app/blog/[slug]/twitter-image.tsx' },
  ] as never;

  it('ignores unrelated paths and routes without an image', async () => {
    expect(await tryServeOgImage('/about', {} as never, routes, loader({ default: OgComponent }))).toBeNull();
    expect(await tryServeOgImage('/twitter-image', {} as never, routes, loader({ default: OgComponent }))).toBeNull();
  });

  it('renders the parent route image with decoded dynamic params as SVG', async () => {
    const l = loader({ default: OgComponent });
    const res = await tryServeOgImage('/blog/hello%20world/opengraph-image', {} as never, routes, l);
    expect(res?.status).toBe(200);
    expect(res?.headers['Content-Type']).toBe('image/svg+xml');
    expect(res?.isBase64).toBe(true);
    const svg = Buffer.from(String(res?.body), 'base64').toString('utf8');
    expect(svg).toContain('<svg');
    expect(svg).toContain('Post hello world');
    const home = await tryServeOgImage('/opengraph-image', {} as never, routes, l);
    expect(Buffer.from(String(home?.body), 'base64').toString('utf8')).toContain('Post home');
  });

  it('keeps a malformed percent-escape as-is and serves twitter images', async () => {
    const res = await tryServeOgImage('/blog/%E0%A4%A/twitter-image', {} as never, routes, loader({ default: OgComponent }));
    expect(Buffer.from(String(res?.body), 'base64').toString('utf8')).toContain('Post %E0%A4%A');
  });

  it('uses the PNG when rasterization is available', async () => {
    vi.mocked(rasterizeSvgToPng).mockResolvedValueOnce(Buffer.from('PNGDATA'));
    const res = await tryServeOgImage('/opengraph-image', {} as never, routes, loader({ default: OgComponent }));
    expect(res?.headers['Content-Type']).toBe('image/png');
    expect(Buffer.from(String(res?.body), 'base64').toString()).toBe('PNGDATA');
  });

  it('returns null for modules without a component or that fail to load', async () => {
    expect(await tryServeOgImage('/opengraph-image', {} as never, routes, loader({}))).toBeNull();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = { load: vi.fn(async () => { throw new Error('nope'); }) } as never;
    expect(await tryServeOgImage('/opengraph-image', {} as never, routes, failing)).toBeNull();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
