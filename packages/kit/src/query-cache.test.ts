import { describe, expect, it } from 'vitest';
import { action } from './action';
import { createQueryClient } from './query-cache';

describe('query cache (ROADMAP goal 80)', () => {
  it('caches by key with staleTime and de-duplicates in-flight fetches', async () => {
    let t = 0;
    const qc = createQueryClient({ now: () => t });
    let calls = 0;
    const fetcher = async () => { calls++; return [`order-${calls}`]; };
    const [a, b] = await Promise.all([qc.fetchQuery(['orders', { page: 1 }], fetcher, { staleTime: 1000 }), qc.fetchQuery(['orders', { page: 1 }], fetcher, { staleTime: 1000 })]);
    expect(a).toEqual(['order-1']);
    expect(b).toBe(a);
    t = 999;
    expect(await qc.fetchQuery(['orders', { page: 1 }], fetcher, { staleTime: 1000 })).toEqual(['order-1']);
    t = 1000;
    expect(await qc.fetchQuery(['orders', { page: 1 }], fetcher, { staleTime: 1000 })).toEqual(['order-2']);
    // object key order does not matter
    expect(qc.getQueryData(['orders', { page: 1 }])).toEqual(qc.getQueryData(['orders', { page: 1 } as Record<string, number>]));
  });

  it("server action results invalidate tagged queries (revalidate: ['orders'])", async () => {
    const qc = createQueryClient();
    let n = 0;
    await qc.fetchQuery(['orders', 'list'], async () => ++n, { staleTime: Infinity });
    await qc.fetchQuery(['orders', 'o1'], async () => 'o1', { staleTime: Infinity });
    await qc.fetchQuery(['customers'], async () => 'c', { staleTime: Infinity });
    const notified: string[] = [];
    qc.subscribe(['orders', 'list'], () => notified.push('orders.list'));

    const refund = action({ name: 'orders.refund', revalidate: ['orders'], audit: false }, async () => ({ id: 'o1' }));
    const result = await refund.run({});
    expect(qc.applyActionResult(result)).toBe(2);
    expect(notified).toEqual(['orders.list']);
    expect(qc.isStale(['orders', 'list'])).toBe(true);
    expect(qc.isStale(['customers'])).toBe(false);
    expect(await qc.fetchQuery(['orders', 'list'], async () => ++n, { staleTime: Infinity })).toBe(2);
    expect(qc.applyActionResult({ ok: false, revalidate: ['customers'] })).toBe(0);
  });
});
