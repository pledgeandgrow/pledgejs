import { action, formResponse, HttpError, httpErrorResponse } from '@pledgestack/kit';
import { auditLog, notifications, requireContext, seeOther, users } from '../../../lib/app';
import { permissions } from '../../../lib/permissions';
import { RoleChange } from '../../../lib/schema';

/** Changes a member's role: CSRF, permission, validation and an audit entry with the before/after diff. */
const changeRole = action(
  {
    name: 'users.role', input: RoleChange, permission: 'users.manage', permissions, revalidate: ['users'],
    audit: {
      log: auditLog,
      target: (input) => `users/${input.id}`,
      before: async (input, ctx) => {
        const u = await (await users()).get(ctx.tenant!, input.id);
        return u ? { role: u.role } : null;
      },
      after: (result: { role: string }) => ({ role: result.role }),
    },
  },
  async (input, ctx) => {
    if (input.id === ctx.user?.id) throw new HttpError(409, 'You cannot change your own role');
    const row = await (await users()).update(ctx.tenant!, input.id, { role: input.role });
    if (!row) throw new HttpError(404, 'User not found');
    await notifications.notify({ tenant: ctx.tenant!, to: [row.id], type: 'users.role', title: `Your role is now ${row.role}`, link: '/' });
    return row;
  },
);

export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const result = await changeRole.handleRequest(request, ctx);
    return formResponse(result, request, { redirectTo: '/users' }) ?? seeOther(request, '/users?error=1');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
