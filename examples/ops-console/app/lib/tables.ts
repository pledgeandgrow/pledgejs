import { createRepository, GLOBAL_SCOPE, loadTable, tableParams, type Database, type FieldKeyring, type TableColumn, type TableState } from '@pledgestack/kit';
import { customerView, type CustomerView } from './customers';
import { Customer, Order, type CustomerRow } from './schema';

/** Table state in the URL: validated, unknown sort columns fall back to the default. */
export const customersTable = tableParams(['created_at', 'name', 'country', 'plan', 'last_seen_at'] as const, { defaultDir: 'desc', pageSize: 20 });
export const ordersTable = tableParams(['placed_at', 'number', 'total', 'status'] as const, { defaultDir: 'desc', pageSize: 25 });

export const customerColumns: TableColumn[] = [
  { key: 'name', label: 'Name', sortable: true },
  { key: 'email', label: 'Email' },
  { key: 'phone', label: 'Phone' },
  { key: 'country', label: 'Country', sortable: true },
  { key: 'plan', label: 'Plan', sortable: true },
  { key: 'created_at', label: 'Customer since', sortable: true },
];

export const orderColumns: TableColumn[] = [
  { key: 'number', label: 'Order', sortable: true },
  { key: 'customer_id', label: 'Customer' },
  { key: 'total', label: 'Total', sortable: true },
  { key: 'refunded', label: 'Refunded' },
  { key: 'status', label: 'Status', sortable: true },
  { key: 'placed_at', label: 'Placed', sortable: true },
];

/** A page of customers, always masked: the list never shows raw PII (reveals are per customer). */
export async function customerPage(db: Database, keyring: FieldKeyring, state: TableState): Promise<{ rows: Array<CustomerView & Record<string, unknown>>; total: number }> {
  const { rows, total } = await loadTable(createRepository(db, Customer, { keyring }), GLOBAL_SCOPE, state, { searchFields: ['name', 'email'] });
  return { rows: rows.map((r) => ({ ...customerView(r as CustomerRow, false) })), total };
}

export async function orderPage(db: Database, state: TableState, filters: Record<string, unknown> = {}) {
  return loadTable(createRepository(db, Order), GLOBAL_SCOPE, state, { searchFields: ['number'], filters });
}
