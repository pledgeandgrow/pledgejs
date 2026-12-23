import { exportResponse, exportRows, httpErrorResponse, loadTable } from 'pledgestack/kit';
import { createOrder } from '../../lib/actions';
import { getDb, orders, requireContext } from '../../lib/app';
import { formError, formReply } from '../../lib/flash';
import { permissions } from '../../lib/permissions';
import { columns, orderFilters, ordersTable } from '../../orders/table';

/** JSON page of orders, or a download of all of them with ?format=csv or xlsx: tenant-scoped and permission-checked. */
export async function GET(request: Request) {
  try {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.read');
    const state = ordersTable.parse(new URL(request.url).searchParams);
    const options = { searchFields: ['customer'], filters: orderFilters(state) };
    const repo = orders(await getDb());
    if (state.format !== 'html') return exportResponse(state.format, columns, exportRows(repo, ctx.tenant, state, options), 'orders');
    const { rows, total } = await loadTable(repo, ctx.tenant, state, options);
    return Response.json({ rows, total });
  } catch (e) {
    return httpErrorResponse(e);
  }
}

export async function POST(request: Request) {
  try {
    const result = await createOrder.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/orders', errorTo: '/orders/new', ok: 'The order was created.' });
  } catch (e) {
    return formError(e, request, '/orders/new');
  }
}
