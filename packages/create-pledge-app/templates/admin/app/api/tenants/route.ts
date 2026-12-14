import { action, formResponse, httpErrorResponse } from '@pledgestack/kit';
import { auditLog, PLATFORM, requireContext, seeOther, tenants } from '../../lib/app';
import { permissions } from '../../lib/permissions';
import { Tenant } from '../../lib/schema';

const createTenant = action(
  { name: 'tenants.create', input: Tenant, permission: 'tenants.manage', permissions, revalidate: ['tenants'], audit: { log: auditLog } },
  async (input) => (await tenants()).create(PLATFORM, input),
);

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const result = await createTenant.handleRequest(request, ctx);
    return formResponse(result, request, { redirectTo: '/tenants' }) ?? seeOther(request, '/tenants?error=1');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
