/**
 * Typed search params (ROADMAP-2 goal 126): one definition types the server
 * parse, the API-route strict parse, `href()` and the client hook.
 */
import { defineSearchParams, sp } from '@pledgestack/kit';
import { useSearchParams } from '@pledgestack/kit/react';

const Orders = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  sort: sp.enum(['created', 'total'] as const).default('created'),
  status: sp.array(sp.enum(['open', 'paid'] as const)),
  q: sp.string().optional(),
});

const parsed = Orders.parse('page=2');
export const page: number = parsed.page;
export const sort: 'created' | 'total' = parsed.sort;
export const status: Array<'open' | 'paid'> = parsed.status;
export const q: string | undefined = parsed.q;
// @ts-expect-error -- q is optional, not string
export const qStr: string = parsed.q;
// @ts-expect-error -- no such param
export const nope = parsed.limit;

const strict = Orders.validate('page=2');
if (strict.ok) {
  const n: number = strict.value.page;
  void n;
} else {
  // @ts-expect-error -- no value on a failed parse
  void strict.value;
}

Orders.href('/orders', { sort: 'total', page: 2 });
// @ts-expect-error -- not one of the sort values
Orders.href('/orders', { sort: 'price' });
// @ts-expect-error -- page is a number
Orders.href('/orders', { page: '2' });

export function Filters() {
  const [params, set] = useSearchParams(Orders);
  set({ status: ['paid'] });
  // @ts-expect-error -- status items are typed
  set({ status: ['refunded'] });
  // @ts-expect-error -- unknown key
  set({ limit: 10 });
  return <span>{params.page.toFixed(0)}</span>;
}
