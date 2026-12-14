import { definePage } from 'pledgestack-client';

// Catch-all params arrive as segments.
export default definePage('/files/*key', {
  component: ({ params }) => <code>{params.key.join(' / ')}</code>,
});
