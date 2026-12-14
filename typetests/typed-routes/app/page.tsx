import { definePage, href } from 'pledgestack-client';

// A static page without search params or a loader.
export default definePage('/', {
  component: () => <a href={href('/orders', { search: { status: ['paid'], page: 2 } })}>Paid orders</a>,
});
