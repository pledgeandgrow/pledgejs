import { action, HttpError } from 'pledgestack/kit';
import { auditLog, notifications, requireContext, users } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { grantableRoles, permissions, type Role } from '../../../lib/permissions';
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
    const target = await (await users()).get(ctx.tenant!, input.id);
    if (!target) throw new HttpError(404, 'User not found');
    if (!grantableRoles(ctx.user!.role as Role, target.role).includes(input.role)) {
      throw new HttpError(403, 'Only an admin can make someone an admin, or change the role of one');
    }
    const row = await (await users()).update(ctx.tenant!, input.id, { role: input.role });
    if (!row) throw new HttpError(404, 'User not found');
    await notifications.notify({ tenant: ctx.tenant!, to: [row.id], type: 'users.role', title: `Your role is now ${row.role}`, link: '/' });
    return row;
  },
);

export async function POST(request: Request) {
  try {
    const result = await changeRole.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/users', ok: 'The role was changed.' });
  } catch (e) {
    return formError(e, request, '/users');
  }
}
