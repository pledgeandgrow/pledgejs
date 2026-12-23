import { defineSearchParams, sp, tableParams, type TableColumn } from 'pledgestack/kit';

export const STATUSES = ['pending', 'paid', 'refunded'] as const;

/** Table state lives in the URL: ?page=2&sort=total&dir=desc&q=ann&status=paid — validated, invalid → default. */
export const ordersTable = defineSearchParams({
  ...tableParams(['placed_on', 'customer', 'total', 'status'] as const, { defaultDir: 'desc' }).spec,
  status: sp.enum(['all', ...STATUSES] as const),
});

/** The rows a table state asks for: the page and the downloads use the same. */
export function orderFilters(state: { status: string }): Record<string, unknown> {
  return state.status === 'all' ? {} : { status: state.status };
}

export const columns: TableColumn[] = [
  { key: 'customer', label: 'Customer', sortable: true },
  { key: 'total', label: 'Total', sortable: true },
  { key: 'status', label: 'Status', sortable: true },
  { key: 'placed_on', label: 'Placed on', sortable: true },
];
