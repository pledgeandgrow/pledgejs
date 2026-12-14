// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { action, issueCsrfToken } from './action';
import { createAuditLog } from './audit';
import { createQueryClient, type QueryClient } from './query-cache';
import { defineLoader, Form, QueryClientProvider, useLoader, useQuery } from './react';
import { defineSchema, f } from './schema';

// action() imports pledgestack-auth, whose index also loads an optional SAML
// verifier with an uninstalled peer dependency that the jsdom transform
// resolves eagerly. Load only the real CSRF and step-up modules action() uses.
vi.mock('pledgestack-auth', async () => ({
  ...(await import('../../auth/src/csrf')),
  ...(await import('../../auth/src/step-up')),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

let roots: Array<{ root: Root; el: HTMLElement }> = [];
afterEach(async () => {
  for (const { root, el } of roots) {
    await act(async () => root.unmount());
    el.remove();
  }
  roots = [];
  vi.unstubAllGlobals();
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push({ root, el });
  await act(async () => root.render(node));
  return el;
}

const text = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="${id}"]`)?.textContent;

// ── Goal 127: loaders with a Query-style cache ────────────────────────────
describe('loaders with a query cache (goal 127)', () => {
  it('de-duplicates: two components on one key share one load', async () => {
    const qc = createQueryClient();
    const load = vi.fn(async (a: { page: number }) => `orders p${a.page}`);
    const Orders = defineLoader('orders', load, { staleTime: 10_000 });
    function A() { const { data } = useLoader(Orders, { page: 1 }); return <i data-testid="a">{data ?? '…'}</i>; }
    function B() { const { data } = useLoader(Orders, { page: 1 }); return <i data-testid="b">{data ?? '…'}</i>; }
    const el = await mount(<QueryClientProvider client={qc}><A /><B /></QueryClientProvider>);
    await flush();
    expect(text(el, 'a')).toBe('orders p1');
    expect(text(el, 'b')).toBe('orders p1');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('stale-while-revalidate: invalidated data stays on screen until the refetch lands', async () => {
    const qc = createQueryClient();
    let release!: () => void;
    let n = 0;
    const Orders = defineLoader('orders', async () => {
      n++;
      if (n > 1) await new Promise<void>((r) => { release = r; });
      return `v${n}`;
    }, { staleTime: Infinity });
    function View() {
      const { data, isFetching } = useLoader(Orders, {});
      return <i data-testid="v">{`${data ?? '…'}${isFetching ? ' (refreshing)' : ''}`}</i>;
    }
    const el = await mount(<QueryClientProvider client={qc}><View /></QueryClientProvider>);
    await flush();
    expect(text(el, 'v')).toBe('v1');
    await act(async () => { qc.invalidateTags(['orders']); });
    await flush();
    expect(text(el, 'v')).toBe('v1 (refreshing)');
    await act(async () => release());
    await flush();
    expect(text(el, 'v')).toBe('v2');
  });

  it('refetches on window focus once data is past its staleTime, not before', async () => {
    let t = 0;
    const qc = createQueryClient({ now: () => t });
    let n = 0;
    function View() {
      const { data } = useQuery(['stats'], async () => `s${++n}`, { staleTime: 1000 });
      return <i data-testid="s">{data ?? '…'}</i>;
    }
    const el = await mount(<QueryClientProvider client={qc}><View /></QueryClientProvider>);
    await flush();
    expect(text(el, 's')).toBe('s1');
    t = 500;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(text(el, 's')).toBe('s1');
    t = 1500;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(text(el, 's')).toBe('s2');
    expect(n).toBe(2);
  });

  it('invalidation by key prefix or by tag refetches only matching queries', async () => {
    const qc = createQueryClient();
    const calls: string[] = [];
    await qc.fetchQuery(['order', 'o1'], async () => calls.push('o1'), { tags: ['orders'], staleTime: Infinity });
    await qc.fetchQuery(['customers'], async () => calls.push('c'), { staleTime: Infinity });
    expect(qc.invalidateTags(['orders'])).toBe(1);
    expect(qc.isStale(['order', 'o1'])).toBe(true);
    expect(qc.isStale(['customers'])).toBe(false);
    expect(qc.invalidate(['customers'])).toBe(1);
    expect(qc.isStale(['customers'])).toBe(true);
  });
});

// ── Goals 128 and 129 share a tiny order app ──────────────────────────────
const quietLog = createAuditLog({ sinks: [{ write() {} }] });
const OrderInput = defineSchema('orders', { id: f.string(), status: f.enum(['open', 'shipped'] as const) });

function orderApp(opts: { fail?: boolean } = {}) {
  const db = new Map([['o1', { id: 'o1', status: 'open' }], ['o2', { id: 'o2', status: 'open' }]]);
  const ship = action({ name: 'orders.ship', input: OrderInput, revalidate: ['orders'], audit: { log: quietLog } }, async (input) => {
    if (opts.fail) throw Object.assign(new (await import('./permissions')).HttpError(409, 'Already invoiced'));
    db.set(input.id, { id: input.id, status: input.status });
    return { id: input.id };
  });
  const csrf = issueCsrfToken();
  const api = { list: vi.fn(async () => [...db.values()].map((o) => `${o.id}:${o.status}`).join(',')), one: vi.fn(async (id: string) => db.get(id)!.status) };
  // The browser's fetch goes to the action endpoint (same handler as the server route).
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('/actions/orders.ship');
    // jsdom's FormData is not Node's: send the same fields urlencoded, as a no-JS post would.
    const body = new URLSearchParams([...(init.body as FormData).entries()] as [string, string][]);
    const req = new Request(`http://localhost${url}`, {
      method: init.method,
      body,
      headers: { ...(init.headers as Record<string, string>), cookie: `__pledge_csrf=${csrf.token}` },
    });
    const r = await ship.handleRequest(req);
    return new Response(JSON.stringify(r), { status: r.ok ? 200 : r.status, headers: { 'content-type': 'application/json' } });
  });
  const OrdersList = defineLoader('orders.list', async () => api.list(), { tags: ['orders'], staleTime: Infinity });
  const OrderDetail = defineLoader('orders.detail', async (a: { id: string }) => api.one(a.id), { tags: ['orders'], staleTime: Infinity });
  function ListPage() { const { data } = useLoader(OrdersList, {}); return <p data-testid="list">{data ?? '…'}</p>; }
  function DetailPage() { const { data } = useLoader(OrderDetail, { id: 'o1' }); return <p data-testid="detail">{data ?? '…'}</p>; }
  return { db, api, csrf, ListPage, DetailPage };
}

async function submit(el: HTMLElement) {
  const form = el.querySelector('form')!;
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await flush();
}

describe('tag-based revalidation (goal 128)', () => {
  it('shipping an order through <Form> refreshes the list page and the detail page', async () => {
    const { api, csrf, ListPage, DetailPage } = orderApp();
    const qc: QueryClient = createQueryClient();
    const el = await mount(
      <QueryClientProvider client={qc}>
        <ListPage />
        <DetailPage />
        <Form action="/actions/orders.ship" schema={OrderInput} csrfToken={csrf.token} values={{ id: 'o1', status: 'shipped' }} />
      </QueryClientProvider>,
    );
    await flush();
    expect(text(el, 'list')).toBe('o1:open,o2:open');
    expect(text(el, 'detail')).toBe('open');
    await submit(el);
    expect(text(el, 'list')).toBe('o1:shipped,o2:open');
    expect(text(el, 'detail')).toBe('shipped');
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api.one).toHaveBeenCalledTimes(2);
  });
});

describe('optimistic updates with rollback (goal 129)', () => {
  function optimisticShip(values: Record<string, string>) {
    return [
      { key: ['orders.detail', { id: values.id }], update: () => `${values.status} (saving)` },
      { key: ['orders.list', {}], update: (cur: string | undefined) => (cur ?? '').replace(`${values.id}:open`, `${values.id}:${values.status}*`) },
    ];
  }

  it('shows the edit at once and rolls back when the server call fails', async () => {
    const { db, csrf, ListPage, DetailPage } = orderApp({ fail: true });
    const qc = createQueryClient();
    const seen: string[] = [];
    const unsub = qc.subscribe(['orders.detail', { id: 'o1' }], () => seen.push(String(qc.getQueryData(['orders.detail', { id: 'o1' }]))));
    const el = await mount(
      <QueryClientProvider client={qc}>
        <ListPage />
        <DetailPage />
        <Form action="/actions/orders.ship" schema={OrderInput} csrfToken={csrf.token} values={{ id: 'o1', status: 'shipped' }} optimistic={optimisticShip} />
      </QueryClientProvider>,
    );
    await flush();
    expect(text(el, 'detail')).toBe('open');
    await submit(el);
    // The optimistic value was shown, then rolled back.
    expect(seen).toContain('shipped (saving)');
    expect(text(el, 'detail')).toBe('open');
    expect(text(el, 'list')).toBe('o1:open,o2:open');
    expect(el.querySelector('[role="alert"]')?.textContent).toBe('Already invoiced');
    expect(db.get('o1')!.status).toBe('open');
    unsub();
  });

  it('rolls back when the network fails, and keeps the edit (then refetches) on success', async () => {
    const qc = createQueryClient();
    await qc.fetchQuery(['cart'], async () => ['a'], { staleTime: Infinity });
    await expect(qc.mutate([{ key: ['cart'], update: (c: string[] | undefined) => [...(c ?? []), 'b'] }], async () => { throw new TypeError('offline'); })).rejects.toThrow('offline');
    expect(qc.getQueryData(['cart'])).toEqual(['a']);
    const r = await qc.mutate([{ key: ['cart'], update: (c: string[] | undefined) => [...(c ?? []), 'b'] }], async () => ({ ok: true, revalidate: ['cart'] }));
    expect(r.ok).toBe(true);
    expect(qc.getQueryData(['cart'])).toEqual(['a', 'b']);
    expect(qc.isStale(['cart'])).toBe(true);
  });

  it('a successful optimistic <Form> keeps the edit and lands the server data', async () => {
    const { csrf, ListPage, DetailPage } = orderApp();
    const qc = createQueryClient();
    const el = await mount(
      <QueryClientProvider client={qc}>
        <ListPage />
        <DetailPage />
        <Form action="/actions/orders.ship" schema={OrderInput} csrfToken={csrf.token} values={{ id: 'o1', status: 'shipped' }} optimistic={optimisticShip} />
      </QueryClientProvider>,
    );
    await flush();
    await submit(el);
    expect(text(el, 'detail')).toBe('shipped');
    expect(text(el, 'list')).toBe('o1:shipped,o2:open');
  });
});
