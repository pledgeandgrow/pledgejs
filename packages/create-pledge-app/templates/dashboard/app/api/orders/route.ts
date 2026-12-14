import { csvResponse, formResponse, httpErrorResponse, loadTable, toCsv } from '@pledgestack/kit';
import { createOrder } from '../../lib/actions';
import { getDb, orders, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';
import { columns, ordersTable } from '../../orders/table';

/** JSON page of orders, or a CSV download with ?format=csv — tenant-scoped and permission-checked. */
export async function GET(request: Request) {
  try {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.read');
    const state = ordersTable.parse(new URL(request.url).searchParams);
    const { rows, total } = await loadTable(orders(await getDb()), ctx.tenant, state, { searchFields: ['customer'] });
    if (state.format === 'csv') return csvResponse(toCsv(columns, rows), 'orders.csv');
    return Response.json({ rows, total });
  } catch (e) {
    return httpErrorResponse(e);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const result = await createOrder.handleRequest(request, ctx);
    return formResponse(result, request, { redirectTo: '/orders' }) ?? Response.redirect(new URL('/orders/new?error=1', request.url), 303);
  } catch (e) {
    return httpErrorResponse(e);
  }
}
