import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { html, unsafeHtml, safeUrl, sql, unsafeSql } from 'pledgestack-shared';
import { html as htmlResponse, redirect as redirectResponse } from 'pledgestack-api';
import { defineRouteGuard } from 'pledgestack-core';
import { PledgeResponse } from './response';

/**
 * ROADMAP goals 34-36 — the framework's HTML, redirect and database sinks
 * refuse raw strings at runtime too (the compile-time half lives in
 * typetests/safe-types.typetest.ts, checked by `pnpm typecheck`).
 */
describe('HTML sinks accept only SafeHtml (goal 34)', () => {
  it('PledgeResponse.html renders SafeHtml and throws on a raw string', () => {
    const r = PledgeResponse.html(html`<p>${'<script>x</script>'}</p>`);
    expect(r.body).toBe('<p>&lt;script&gt;x&lt;/script&gt;</p>');
    expect(r.headers['Content-Type']).toMatch(/text\/html/);
    expect(() => PledgeResponse.html('<script>alert(1)</script>' as never)).toThrow(TypeError);
  });

  it('pledgestack-api html() renders SafeHtml and throws on a raw string', () => {
    expect(htmlResponse(unsafeHtml('<b>ok</b>', 'static test markup')).body).toBe('<b>ok</b>');
    expect(() => htmlResponse('<img src=x onerror=alert(1)>' as never)).toThrow(TypeError);
  });
});

describe('redirect sinks accept only SafeUrl or same-origin paths (goal 35)', () => {
  const base = 'https://app.example.com';
  it('PledgeResponse.redirect', () => {
    expect(PledgeResponse.redirect('/home').headers.Location).toBe('/home');
    expect(PledgeResponse.redirect(safeUrl('/a?b=1', { base })).headers.Location).toBe('/a?b=1');
    expect(() => PledgeResponse.redirect('https://evil.com' as never)).toThrow();
    expect(() => PledgeResponse.redirect('//evil.com' as never)).toThrow();
    expect(() => PledgeResponse.permanentRedirect('/\\evil.com' as never)).toThrow();
  });

  it('pledgestack-api redirect()', () => {
    expect(redirectResponse('/x').headers.Location).toBe('/x');
    expect(() => redirectResponse('javascript:alert(1)' as never)).toThrow();
  });

  it('route guard redirectTo is validated at definition time', async () => {
    const guard = defineRouteGuard(() => ({ status: 401, headers: {}, body: '' }), { redirectTo: '/login' });
    const res = await guard({} as never);
    expect(res?.headers.Location).toBe('/login');
    expect(() => defineRouteGuard(() => null, { redirectTo: '//evil.com' as never })).toThrow();
  });
});

describe('database adapters accept only sql`` queries (goal 36)', () => {
  afterEach(() => {
    vi.doUnmock('pg');
    vi.doUnmock('drizzle-orm/node-postgres');
    vi.resetModules();
  });

  it('drizzle-postgres query() sends text and bind values separately and refuses strings', async () => {
    const query = vi.fn(async () => ({ rowCount: 1, rows: [{ id: 1 }] }));
    const pool = { connect: vi.fn(), end: vi.fn(), query };
    vi.resetModules();
    vi.doMock('pg', () => ({ Pool: class { constructor() { return pool as never; } } }));
    vi.doMock('drizzle-orm/node-postgres', () => ({ drizzle: () => ({}) }));
    const { createDrizzleAdapter } = await import('./database');
    const db = await createDrizzleAdapter({ type: 'postgres', url: 'postgres://x' });
    const evil = "1; drop table users --";
    const rows = await db.query!(sql`select * from users where id = ${evil}`);
    expect(rows).toEqual([{ id: 1 }]);
    expect(query).toHaveBeenCalledWith('select * from users where id = $1', [evil]);
    await expect(db.query!(`select * from users where id = ${evil}` as never)).rejects.toThrow(TypeError);
    await db.query!(unsafeSql('select 1', 'constant health probe'));
    expect(query).toHaveBeenLastCalledWith('select 1', []);
  });
});

describe('file sinks take only SafePath (goal 37)', () => {
  const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  it.each([
    ['./node.ts', /trySafePath\(publicDir, /],
    ['./virtual-modules.ts', /trySafePath\(publicDir, /],
    ['./seo-routes.ts', /trySafePath\(publicDir, filename\)/],
    ['../../api/src/upload.ts', /safePath\(uploadDir, filename\)/],
  ])('%s resolves request-derived paths through safePath', (file, re) => {
    expect(src(file)).toMatch(re);
  });
});

describe('request inputs are Untrusted until validated (goal 40)', () => {
  it('untrustedInput() exposes the request context as Untrusted values', async () => {
    const { setRequestContext, clearRequestContext, untrustedInput } = await import('./server-utils');
    const { validate, InputValidationError } = await import('pledgestack-shared');
    setRequestContext({
      url: new URL('http://localhost/orders/42?page=2'), method: 'GET', headers: { 'x-a': '1' },
      params: { id: '42' }, query: { page: '2' }, cookies: {},
    });
    try {
      const input = untrustedInput();
      expect((input.params as unknown as { id?: string }).id).toBeUndefined();
      const isId = (v: unknown): v is { id: string } =>
        typeof v === 'object' && v !== null && /^\d+$/.test(String((v as { id?: unknown }).id));
      expect(validate(isId, input.params)).toEqual({ id: '42' });
      expect(() => validate((v): v is { page: number } => typeof (v as { page?: unknown }).page === 'number', input.query))
        .toThrow(InputValidationError);
    } finally {
      clearRequestContext();
    }
  });

  it('the request handler attaches req.input', () => {
    expect(readFileSync(new URL('./handler.ts', import.meta.url), 'utf8')).toMatch(/pledgeReq\.input = requestInput\(pledgeReq\)/);
  });
});
