import { csvResponse, HttpError, toCsv } from '@pledgestack/kit';
import { TENANT } from '../../../lib/flags';
import { errorResponse } from '../../../lib/respond';
import { requireRequest } from '../../../lib/session';
import { customerColumns, customerPage, customersTable } from '../../../lib/tables';

/** Masked CSV of the customer list (behind the customers.csv-export flag). Raw PII leaves only through a GDPR export. */
export async function GET(request: Request) {
  try {
    const ctx = await requireRequest(request, 'customers.read');
    if (!(await ctx.ops.flags.isEnabled('customers.csv-export', { tenant: TENANT, user: ctx.user }))) throw new HttpError(404, 'Not found');
    const state = customersTable.parse(new URL(request.url).searchParams);
    const { rows } = await customerPage(ctx.ops.db, ctx.ops.keyring, { ...state, format: 'csv' });
    await ctx.ops.audit.record({ actor: ctx.user.id, action: 'customers.csv', outcome: 'success', meta: { rows: rows.length } });
    return csvResponse(toCsv(customerColumns, rows), 'customers.csv');
  } catch (e) {
    return errorResponse(request, e);
  }
}
