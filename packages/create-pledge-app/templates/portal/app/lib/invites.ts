import { createHash, randomBytes } from 'node:crypto';
import { acrossTenants, action, HttpError, sql, type ActionContext } from 'pledgestack/kit';
import { auditLog, getDb, mailer, repos } from './app';
import { demoMode } from './demo';
import { permissions } from './permissions';
import { ORG_NAMES } from './format';
import { InviteInput, InviteRef, type InviteRow } from './schema';

export interface InviteContext extends ActionContext {
  /** Where the app runs, for links in development. */
  origin?: string;
}

/** How long an emailed invite link works. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The stored form of an invite token: its SHA-256, never the token itself. */
export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Invite a teammate into the caller's organisation only (tenant comes from
 * the session, never the form). A hardened form (`protect`): the page issues
 * a single-use token bound to this browser, user and form, and the route
 * refuses replays, extra fields, honeypot fills and floods.
 *
 * The emailed link carries a random 256-bit token; only its hash is stored.
 * It expires after 7 days and works once (see `acceptInvite`).
 */
export const sendInvite = action(
  { name: 'team.invite', input: InviteInput, permission: 'team.invite', permissions, protect: 'default', audit: { log: auditLog } },
  async (input, ctx) => {
    // Checked before anything is stored: a link to localhost helps nobody.
    const origin = inviteOrigin(ctx);
    const token = randomBytes(32).toString('base64url');
    // Sam@Example.com and sam@example.com are the same person.
    const email = input.email.toLowerCase();
    // One working link per person: a new invite replaces the unused ones.
    await (await getDb()).execute(sql`DELETE FROM invites WHERE tenant_id = ${ctx.tenant!.tenantId} AND LOWER(email) = ${email} AND accepted_at IS NULL`);
    const invite = await (await repos()).invites.create(ctx.tenant!, {
      ...input,
      email,
      token_hash: hashInviteToken(token),
      expires_at: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
    });
    const org = ORG_NAMES[ctx.tenant!.tenantId] ?? ctx.tenant!.tenantId;
    await mailer.email('invite', email, { org, url: `${origin}/accept-invite?token=${encodeURIComponent(token)}` });
    return { id: invite.id };
  },
);

/**
 * The address in invite links. Outside development it never comes from the
 * request, whose Host header could be forged to send people to another site.
 */
function inviteOrigin(ctx: InviteContext): string {
  const configured = process.env.PUBLIC_URL;
  if (configured) return new URL(configured).origin;
  if (!demoMode()) throw new HttpError(503, 'Invites cannot be sent: PUBLIC_URL is not set');
  return ctx.origin ?? 'http://localhost:3000';
}

/** Withdraw an invite that was not accepted yet. */
export const revokeInvite = action(
  { name: 'team.invite.revoke', input: InviteRef, permission: 'team.invite', permissions, audit: { log: auditLog, target: (input) => `invites/${input.id}` } },
  async (input, ctx) => {
    const { rowsAffected } = await (await getDb()).execute(
      sql`DELETE FROM invites WHERE tenant_id = ${ctx.tenant!.tenantId} AND id = ${input.id} AND accepted_at IS NULL`,
    );
    if (rowsAffected !== 1) {
      const invite = await (await repos()).invites.get(ctx.tenant!, input.id);
      throw invite ? new HttpError(409, 'This invite was already accepted') : new HttpError(404, 'Invite not found. It may have been withdrawn already.');
    }
    return { id: input.id };
  },
);

export type InviteState =
  | { status: 'valid'; invite: InviteRow & { tenant_id: string } }
  | { status: 'invalid' | 'expired' | 'used' };

/** Look an invite up by the token from its link (across tenants: the token is the credential). */
export async function findInvite(token: string): Promise<InviteState> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { status: 'invalid' };
  const db = await getDb();
  const [row] = await db.query<InviteRow & { tenant_id: string }>(
    // SAFETY: who holds the 256-bit token may see this one invite; it says which tenant they join
    acrossTenants('an invite is found by its secret token', sql`SELECT * FROM invites WHERE token_hash = ${hashInviteToken(token)}`),
  );
  if (!row) return { status: 'invalid' };
  if (row.accepted_at) return { status: 'used' };
  if (Date.parse(row.expires_at) <= Date.now()) return { status: 'expired' };
  return { status: 'valid', invite: row };
}

/**
 * Accept an invite: one UPDATE that only succeeds while the invite is unused
 * and unexpired, so two concurrent accepts can't both win. Returns the
 * accepted invite, or why it could not be accepted.
 */
export async function acceptInvite(token: string): Promise<InviteState> {
  const state = await findInvite(token);
  if (state.status !== 'valid') return state;
  const now = new Date().toISOString();
  const { rowsAffected } = await (await getDb()).execute(
    sql`UPDATE invites SET accepted_at = ${now}
        WHERE tenant_id = ${state.invite.tenant_id} AND token_hash = ${hashInviteToken(token)} AND accepted_at IS NULL AND expires_at > ${now}`,
  );
  if (rowsAffected !== 1) return { status: 'used' };
  await auditLog.record({
    // The invitee has no account yet: the invite itself is the actor (no PII in the log).
    actor: `invite:${state.invite.id}`,
    action: 'team.invite.accept',
    target: `invites/${state.invite.id}`,
    tenant: state.invite.tenant_id,
    outcome: 'success',
  });
  return state;
}
