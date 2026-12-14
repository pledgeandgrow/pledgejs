import { definePage, href } from 'pledgestack-client';

export const hydration = 'none';

export default definePage('/orders/:id', {
  async loader({ params }) {
    return { order: { id: params.id, lines: [{ sku: 'A-1', qty: 2 }] } };
  },
  component: ({ data, params }) => (
    <article>
      <h1>{data.order.id === params.id ? data.order.id : 'mismatch'}</h1>
      <p>{data.order.lines.reduce((n, l) => n + l.qty, 0)} items</p>
      <a href={href('/orders', { search: { sort: 'total' } })}>All orders</a>
    </article>
  ),
});
