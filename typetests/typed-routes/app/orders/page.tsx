import { defineSearchParams, sp } from '@pledgestack/kit';
import { definePage, href } from 'pledgestack-client';

// The schema is exported as `search`: the route types register it, so links
// to /orders type-check their search params.
export const search = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  sort: sp.enum(['created', 'total'] as const).default('created'),
  status: sp.array(sp.enum(['open', 'paid'] as const)),
  q: sp.string().optional(),
  from: sp.date(),
});

export const hydration = 'none';

export default definePage('/orders', {
  search,
  async loader({ search }) {
    // search is validated and typed here, too.
    const rows = [{ id: 'o1', total: 42 }].slice(0, search.page * 20);
    return { rows, total: rows.length, sort: search.sort };
  },
  component({ data, search }) {
    // A page linking to itself: no type cycle (the registry only references `search`).
    const next = href('/orders', { search: { ...search, page: search.page + 1 } });
    return (
      <div>
        {data.rows.map((r) => <a key={r.id} href={href('/orders/:id', { params: { id: r.id } })}>{r.total.toFixed(2)}</a>)}
        <a href={next}>Next ({data.total}, {data.sort})</a>
      </div>
    );
  },
});
