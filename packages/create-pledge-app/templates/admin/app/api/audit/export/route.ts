import { exportResponse, HttpError, httpErrorResponse } from 'pledgestack/kit';
import { auditEvents, flags, requireContext } from '../../../lib/app';
import { permissions } from '../../../lib/permissions';

const columns = ['at', 'actor', 'action', 'target', 'outcome', 'changes'].map((key) => ({ key, label: key }));

/** The audit log as ?format=csv or xlsx, for tenants with the `reports.export` feature. */
export async function GET(request: Request) {
  try {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'audit.read');
    if (!(await flags.isEnabled('reports.export', ctx))) throw new HttpError(404, 'Not Found');
    const format = new URL(request.url).searchParams.get('format') === 'xlsx' ? 'xlsx' : 'csv';
    const rows = (await auditEvents(ctx)).map((e) => ({ ...e, changes: e.diff ? JSON.stringify(e.diff) : '' }));
    return exportResponse(format, columns, rows, 'audit-log');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
