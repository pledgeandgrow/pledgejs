// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './query-cache';
import type { QueryResult } from './query-client';
import { QueryClientProvider, queryRef, useServerQuery } from './react';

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

type Order = { id: string; title: string };
const order = queryRef<{ __input?: { id: string }; __output?: Order }>('orders.get', '/api/order', { staleTime: 60_000 });

/** A fake server: one row per id, each answer tagged with the row it read. */
function server() {
  const titles: Record<string, string> = { a: 'A', b: 'B' };
  const hits: string[] = [];
  const fetchMock = vi.fn(async (url: string) => {
    const input = JSON.parse(new URL(url, 'http://app.test').searchParams.get('_input')!) as { id: string };
    hits.push(input.id);
    const body: QueryResult<Order> = { ok: true, data: { id: input.id, title: titles[input.id] }, tags: [`orders:${input.id}`] };
    return Response.json(body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { titles, hits };
}

function Title({ id }: { id: string }) {
  const { data, isLoading } = useServerQuery(order, { id });
  return <i data-testid={id}>{isLoading ? '…' : data?.title}</i>;
}

describe('useServerQuery', () => {
  it('refetches only the query whose row an action wrote', async () => {
    const { titles, hits } = server();
    const qc = createQueryClient();
    const el = await mount(<QueryClientProvider client={qc}><Title id="a" /><Title id="b" /></QueryClientProvider>);
    await flush();
    expect(text(el, 'a')).toBe('A');
    expect(text(el, 'b')).toBe('B');
    expect(hits.sort()).toEqual(['a', 'b']);

    titles.a = 'A2';
    await act(async () => { qc.applyActionResult({ ok: true, revalidate: ['orders', 'orders:a'] }); });
    await flush();
    expect(text(el, 'a')).toBe('A2');
    expect(text(el, 'b')).toBe('B');
    expect(hits.sort()).toEqual(['a', 'a', 'b']);
  });

  it('what the server rendered with is used without a fetch, and still invalidates', async () => {
    const { titles, hits } = server();
    const qc = createQueryClient();
    const initial: QueryResult<Order> = { ok: true, data: { id: 'a', title: 'from server' }, tags: ['orders:a'] };
    function Seeded() {
      const { data } = useServerQuery(order, { id: 'a' }, { initial });
      return <i data-testid="a">{data?.title}</i>;
    }
    const el = await mount(<QueryClientProvider client={qc}><Seeded /></QueryClientProvider>);
    await flush();
    expect(text(el, 'a')).toBe('from server');
    expect(hits).toEqual([]);

    titles.a = 'A3';
    await act(async () => { qc.invalidateTags(['orders:*']); });
    await flush();
    expect(text(el, 'a')).toBe('A3');
    expect(hits).toEqual(['a']);
  });

  it('when another viewer signs in, the old data leaves the screen and the new data loads', async () => {
    let viewer = { name: 'alice', scope: 'scope-a' };
    const fetchMock = vi.fn(async () => Response.json({ ok: true, data: { id: 'me', title: viewer.name }, tags: ['users:me'], scope: viewer.scope }));
    vi.stubGlobal('fetch', fetchMock);
    const qc = createQueryClient();
    const seen: string[] = [];
    function Me() {
      const { data, isLoading } = useServerQuery(order, { id: 'me' });
      seen.push(isLoading ? '…' : data!.title);
      return <i data-testid="me">{isLoading ? '…' : data?.title}</i>;
    }
    const el = await mount(<QueryClientProvider client={qc}><Me /></QueryClientProvider>);
    await flush();
    expect(text(el, 'me')).toBe('alice');
    const before = fetchMock.mock.calls.length;

    viewer = { name: 'bob', scope: 'scope-b' };
    await act(async () => { qc.invalidateTags(['users:me']); });
    await flush();
    expect(text(el, 'me')).toBe('bob');
    // Alice's name is never rendered after Bob's first answer arrived.
    expect(seen.slice(seen.lastIndexOf('…'))).not.toContain('alice');
    // One discarded answer plus one stored: no refetch loop.
    expect(fetchMock.mock.calls.length - before).toBe(2);
  });
});
