import { action } from '@pledgestack/kit';
import { auditLog, mailer, repos } from './app';
import { permissions } from './permissions';
import { Invite } from './schema';

/**
 * Invite a teammate into the caller's organisation only (tenant comes from
 * the session, never the form). A hardened form (`protect`): the page issues
 * a single-use token bound to this browser, user and form, and the route
 * refuses replays, extra fields, honeypot fills and floods.
 */
export const sendInvite = action(
  { name: 'team.invite', input: Invite, permission: 'team.invite', permissions, protect: 'default', audit: { log: auditLog } },
  async (input, ctx) => {
    const invite = await (await repos()).invites.create(ctx.tenant!, input);
    const origin = process.env.PUBLIC_URL ?? 'http://localhost:3000';
    await mailer.email('invite', input.email, { org: ctx.user?.id?.split('-')[0] ?? 'your', url: `${origin}/accept-invite?id=${invite.id}` });
    return { id: invite.id };
  },
);
