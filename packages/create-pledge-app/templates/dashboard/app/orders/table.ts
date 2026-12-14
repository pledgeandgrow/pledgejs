import { tableParams, type TableColumn } from '@pledgestack/kit';

/** Table state lives in the URL: ?page=2&sort=total&dir=desc&q=ann — validated, invalid → default. */
export const ordersTable = tableParams(['placed_on', 'customer', 'total', 'status'] as const, { defaultDir: 'desc' });

export const columns: TableColumn[] = [
  { key: 'customer', label: 'Customer', sortable: true },
  { key: 'total', label: 'Total', sortable: true },
  { key: 'status', label: 'Status', sortable: true },
  { key: 'placed_on', label: 'Placed on', sortable: true },
];
