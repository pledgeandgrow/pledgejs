import { action, formResponse, httpErrorResponse } from '@pledgestack/kit';
import { auditLog, flags, requireContext, seeOther, settings } from '../../lib/app';
import { permissions } from '../../lib/permissions';
import { Settings } from '../../lib/schema';

const saveSettings = action(
  {
    name: 'settings.update', input: Settings, permission: 'settings.manage', permissions, revalidate: ['settings'],
    audit: {
      log: auditLog,
      target: () => 'settings',
      before: async (_input, ctx) => {
        const { rows } = await (await settings()).list(ctx.tenant!, { pageSize: 1 });
        return rows[0] ? { org_name: rows[0].org_name, support_email: rows[0].support_email, require_mfa: rows[0].require_mfa } : null;
      },
      after: (row: { org_name: string; support_email: string; require_mfa: boolean }) => ({ org_name: row.org_name, support_email: row.support_email, require_mfa: row.require_mfa }),
    },
  },
  async (input, ctx) => {
    const repo = await settings();
    const { rows } = await repo.list(ctx.tenant!, { pageSize: 1 });
    return rows[0] ? (await repo.update(ctx.tenant!, rows[0].id, input))! : repo.create(ctx.tenant!, input);
  },
);

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const form = await request.clone().formData();
    const result = await saveSettings.handleRequest(request, ctx);
    if (result.ok) {
      // Feature flags for this tenant, evaluated on the server on every request.
      for (const name of flags.names) await flags.set(name, { tenant: ctx.user.tenantId }, form.get(`flag:${name}`) === 'on');
    }
    return formResponse(result, request, { redirectTo: '/settings?saved=1' }) ?? seeOther(request, '/settings?error=1');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
