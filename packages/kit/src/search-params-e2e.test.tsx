// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defineSearchParams, sp, SearchParamsError } from './search-params';
import { useSearchParams } from './react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * ROADMAP-2 goal 126: one definition parses filters, sort and pagination on
 * the server (page loader: defaults; API route: 400) and in the browser
 * (useSearchParams). A bad param never crashes.
 */
const Orders = defineSearchParams({
  page: sp.int({ min: 1, max: 1000 }).default(1),
  sort: sp.enum(['created', 'total'] as const).default('created'),
  status: sp.array(sp.enum(['open', 'paid', 'void'] as const)),
  q: sp.string({ max: 40 }).optional(),
});

/** An API route using the definition (the shape of app/api/orders/route.ts). */
function GET(req: Request): Response {
  try {
    const p = Orders.parseOrThrow(new URL(req.url).searchParams);
    return Response.json({ page: p.page, sort: p.sort, status: p.status, q: p.q ?? null });
  } catch (err) {
    if (err instanceof SearchParamsError) return err.toResponse();
    throw err;
  }
}

/** A page loader using it: invalid input falls back to defaults. */
function loader(url: string) {
  return Orders.parse(new URL(url).searchParams);
}

describe('typed search params end to end (goal 126)', () => {
  it('an API route answers 400 naming the bad keys, without echoing values', async () => {
    const res = GET(new Request('https://x.test/api/orders?page=0&sort=<script>&status=paid&status=bogus'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({
      error: 'invalid_search_params',
      issues: [
        { key: 'page', expected: 'int' },
        { key: 'sort', expected: 'enum' },
        { key: 'status', expected: 'array' },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('script');
  });

  it('a valid request parses to typed values', async () => {
    const res = GET(new Request('https://x.test/api/orders?page=3&sort=total&status=open&status=paid&q=acme'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ page: 3, sort: 'total', status: ['open', 'paid'], q: 'acme' });
  });

  it('a page loader gets defaults for bad params', () => {
    expect(loader('https://x.test/orders?page=-4&sort=drop%20table&status=void&q=' + 'x'.repeat(41))).toEqual({
      page: 1, sort: 'created', status: ['void'], q: undefined,
    });
  });

  it('never throws on hostile input (fuzzed)', () => {
    const chars = ['%', '%00', '%zz', '&', '=', '?', '#', '[]', 'page', 'sort', 'status', '\u0000', '\ud800', 'é', '9'.repeat(30), '-', '.', 'NaN', 'Infinity', '__proto__', 'constructor'];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 2000; i++) {
      let q = '';
      const n = Math.floor(rnd() * 12);
      for (let j = 0; j < n; j++) q += chars[Math.floor(rnd() * chars.length)];
      expect(() => Orders.parse(q)).not.toThrow();
      expect(() => Orders.validate(q)).not.toThrow();
      const req = new Request(`https://x.test/api/orders?${q.replace(/#/g, '%23')}`);
      let res: Response | undefined;
      expect(() => { res = GET(req); }).not.toThrow();
      expect([200, 400]).toContain(res!.status);
    }
  });

  it('useSearchParams reads and writes the URL with the same definition', async () => {
    window.history.replaceState(null, '', '/orders?page=2&sort=bogus');
    const seen: string[] = [];
    let setter: ((p: { page?: number; sort?: 'created' | 'total' }) => void) | undefined;
    function OrdersFilters() {
      const [params, set] = useSearchParams(Orders);
      setter = set;
      seen.push(`${params.page}:${params.sort}`);
      return <span>{params.page}</span>;
    }
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => root.render(<OrdersFilters />));
    expect(seen.at(-1)).toBe('2:created');
    await act(async () => setter!({ sort: 'total', page: 1 }));
    expect(window.location.search).toBe('?sort=total');
    expect(seen.at(-1)).toBe('1:total');
    await act(async () => {
      window.history.pushState(null, '', '/orders?page=5');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(seen.at(-1)).toBe('5:created');
    await act(async () => root.unmount());
    el.remove();
  });

  it('renders on the server from the loader values', () => {
    function Page() {
      const [p] = useSearchParams(Orders, loader('https://x.test/orders?page=4'));
      return <b>{p.page}</b>;
    }
    expect(renderToString(<Page />)).toBe('<b>4</b>');
  });
});
