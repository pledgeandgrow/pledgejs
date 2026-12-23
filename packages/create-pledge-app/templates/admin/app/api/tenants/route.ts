import { action, HttpError, sql } from 'pledgestack/kit';
import { auditLog, getDb, PLATFORM, requireContext, tenants } from '../../lib/app';
import { formError, formReply } from '../../lib/flash';
import { permissions } from '../../lib/permissions';
import { Tenant } from '../../lib/schema';

const createTenant = action(
  { name: 'tenants.create', input: Tenant, permission: 'tenants.manage', permissions, revalidate: ['tenants'], audit: { log: auditLog } },
  async (input) => {
    const name = input.name.trim();
    if (!name) throw new HttpError(422, 'Enter a name');
    const same = await (await getDb()).query(sql`SELECT id FROM tenants WHERE tenant_id = ${PLATFORM.tenantId} AND LOWER(name) = LOWER(${name})`);
    if (same.length > 0) throw new HttpError(409, 'There is already a tenant with this name.');
    return (await tenants()).create(PLATFORM, { ...input, name });
  },
);

export async function POST(request: Request) {
  try {
    const result = await createTenant.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/tenants', ok: 'The tenant was created.' });
  } catch (e) {
    return formError(e, request, '/tenants');
  }
}
