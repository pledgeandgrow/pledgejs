import { action, f } from 'pledgestack/kit';
import { untrusted, validate } from 'pledgestack/server';
import { auditLog, flags, requireContext, settings } from '../../lib/app';
import { formError, formReply } from '../../lib/flash';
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
      const diff: Record<string, { from: boolean; to: boolean }> = {};
      for (const name of flags.names) {
        const [from, to] = [await flags.isEnabled(name, ctx), validate(f.boolean(), untrusted(form.get(`flag:${name}`), 'text'))];
        if (from === to) continue;
        await flags.set(name, { tenant: ctx.user.tenantId }, to);
        diff[name] = { from, to };
      }
      if (Object.keys(diff).length > 0) {
        await auditLog.record({ actor: ctx.user.id, tenant: ctx.user.tenantId, action: 'flags.update', target: 'settings', outcome: 'success', diff });
      }
    }
    return formReply(result, request, { to: result.ok ? '/settings?saved=1' : '/settings' });
  } catch (e) {
    return formError(e, request, '/settings');
  }
}
