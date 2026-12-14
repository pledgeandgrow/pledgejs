/**
 * ROADMAP goal 40: `Untrusted<T>` request inputs — a route declares schemas
 * for params/query/body/headers/cookies and the handler receives validated,
 * typed values; invalid input answers 400 without leaking details.
 */
import { describe, it, expect } from 'vitest';
import { requestInput, validate, type PledgeRequest, type Untrusted } from 'pledgestack-shared';
import { defineApiRoute, validateRequestInput } from './index';

function req(over: Partial<PledgeRequest> = {}): PledgeRequest {
  const r: PledgeRequest = {
    url: new URL('http://localhost/api/orders/42?page=2'),
    method: 'POST',
    headers: { 'x-tenant': 'acme' },
    params: { id: '42' },
    query: { page: '2' },
    cookies: { theme: 'dark' },
    body: { qty: 3 },
    ...over,
  };
  r.input = requestInput(r);
  return r;
}

const Id = {
  safeParse(v: unknown) {
    const o = v as { id?: unknown };
    return typeof o?.id === 'string' && /^\d+$/.test(o.id)
      ? { success: true as const, data: { id: Number(o.id) } }
      : { success: false as const, error: { secret: 'internal schema detail' } };
  },
};
const Body = {
  parse(v: unknown): { qty: number } {
    const o = v as { qty?: unknown };
    if (typeof o?.qty !== 'number' || o.qty < 1) throw new Error('qty must be >= 1 (got ' + JSON.stringify(o?.qty) + ')');
    return { qty: o.qty };
  },
};
const isPage = (v: unknown): v is { page: string } => typeof (v as { page?: unknown })?.page === 'string';
const isTenant = (v: unknown): v is { 'x-tenant': string } => typeof (v as Record<string, unknown>)?.['x-tenant'] === 'string';
const isTheme = (v: unknown): v is { theme: 'dark' | 'light' } => ['dark', 'light'].includes((v as { theme?: string })?.theme ?? '');

describe('goal 40: defineApiRoute({ validate })', () => {
  it('hands the handler validated, typed values for every declared input', async () => {
    const route = defineApiRoute(
      (_req, input) => {
        const id: number = input.params.id;
        const qty: number = input.body.qty;
        const page: string = input.query.page;
        const tenant: string = input.headers['x-tenant'];
        const theme: 'dark' | 'light' = input.cookies.theme;
        return { status: 200, headers: {}, body: JSON.stringify({ id, qty, page, tenant, theme }) };
      },
      { validate: { params: Id, body: Body, query: isPage, headers: isTenant, cookies: isTheme } },
    );
    const res = await route(req());
    expect(res.status).toBe(200);
    expect(JSON.parse(String(res.body))).toEqual({ id: 42, qty: 3, page: '2', tenant: 'acme', theme: 'dark' });
  });

  it('answers 400 naming only the failed inputs — no schema issues or values leak', async () => {
    let called = false;
    const route = defineApiRoute(
      () => {
        called = true;
        return { status: 200, headers: {}, body: '' };
      },
      { validate: { params: Id, body: Body } },
    );
    const res = await route(req({ params: { id: 'x;drop' }, body: { qty: '<script>' } }));
    expect(called).toBe(false);
    expect(res.status).toBe(400);
    const body = String(res.body);
    expect(JSON.parse(body)).toEqual({ error: 'Invalid request', invalid: ['params', 'body'] });
    expect(body).not.toContain('internal schema detail');
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('drop');
  });

  it('a throwing predicate is a 400, not a 500', async () => {
    const route = defineApiRoute(() => ({ status: 200, headers: {}, body: '' }), {
      validate: { query: (_v: unknown): _v is { a: string } => { throw new Error('boom'); } },
    });
    expect((await route(req())).status).toBe(400);
  });

  it('validates after middleware and rate limiting', async () => {
    const route = defineApiRoute((_r, input) => ({ status: 200, headers: {}, body: String(input.params.id) }), {
      validate: { params: Id },
      middleware: [async (r) => (r.headers['x-block'] ? { status: 403, headers: {}, body: '' } : null)],
    });
    expect((await route(req({ headers: { 'x-block': '1' } }))).status).toBe(403);
    expect((await route(req())).body).toBe('42');
  });

  it('works without req.input (builds the Untrusted view itself) and leaves raw accessors working', () => {
    const r = req();
    delete r.input;
    const v = validateRequestInput(r, { params: Id });
    expect(v.ok && v.input.params.id).toBe(42);
    // Deprecated raw accessors keep working for compatibility.
    expect(r.params.id).toBe('42');
  });

  it('routes without validate are unchanged', async () => {
    const h = () => ({ status: 204, headers: {}, body: '' });
    expect(defineApiRoute(h)).toBe(h);
  });

  it('Untrusted values cannot be used as plain values', () => {
    const r = req();
    const params: Untrusted<Record<string, string>> = r.input!.params;
    // @ts-expect-error -- an Untrusted box has no readable fields
    expect(params.id).toBeUndefined();
    // @ts-expect-error -- nor is it assignable to the plain record type
    const plain: Record<string, string> = r.input!.query;
    expect(String(plain)).toBe('[Untrusted]');
    expect(JSON.stringify({ q: r.input!.query })).toBe('{"q":"[Untrusted]"}');
    // Only validate() opens the box.
    expect(validate(isPage, r.input!.query).page).toBe('2');
  });
});

describe('defineApiRoute dispatch marker', () => {
  it('marks every returned handler so route.ts exports are called with a PledgeRequest', async () => {
    const { PLEDGE_API_ROUTE } = await import('pledgestack-shared');
    const { defineApiRoute } = await import('./route');
    const plain = async () => ({ status: 200, headers: {}, body: null });
    const variants = [
      defineApiRoute(plain),
      defineApiRoute(plain, { validate: { query: (q: unknown): q is object => typeof q === 'object' } }),
      defineApiRoute(plain, { rateLimit: { windowMs: 1000, max: 1 } }),
    ];
    for (const fn of variants) expect((fn as unknown as Record<symbol, unknown>)[PLEDGE_API_ROUTE]).toBe(true);
    // Wrapping the same function twice does not throw on the second mark.
    expect(() => defineApiRoute(plain)).not.toThrow();
  });
});
