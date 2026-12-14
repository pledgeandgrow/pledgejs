import { action, decryptField, HttpError, sql, type AuditLog } from '@pledgestack/kit';
import { markStepUp, type StepUpSession } from 'pledgestack/auth';
import { eraseCustomer, getCustomer, gdprFor, grantReveal } from './customers';
import { isFlagName, TENANT } from './flags';
import { getOps } from './ops';
import { permissions } from './permissions';
import { decideRefund, getRefund, requestRefund } from './refunds';
import { CustomerRef, FlagInput, RefundDecisionInput, RefundRequestInput, StepUpInput, type RefundRow } from './schema';

// kit's action() cannot infer the result type for audit callbacks that are
// written before the handler (FRICTION.md): name it explicitly.
type ExportResult = Awaited<ReturnType<ReturnType<typeof gdprFor>['exportData']>>;
type EraseResult = Awaited<ReturnType<typeof eraseCustomer>>;
type DecideResult = Awaited<ReturnType<typeof decideRefund>>;
import type { RequestContext } from './session';

/**
 * Every state change is a kit `action()`: CSRF check, input validation,
 * permission, step-up and an audit entry (with PII redacted) come from the
 * definition, so a route handler cannot forget one of them.
 */

/** The audit log is opened at boot; actions are defined at module load. */
export const auditLog: AuditLog = {
  sinks: [],
  async record(event) {
    return (await getOps()).audit.record(event);
  },
};

const audit = { log: auditLog };

/** The action context for a request context. */
export function actionCtx(ctx: RequestContext) {
  return { user: { id: ctx.user.id, role: ctx.user.role }, session: ctx.session, ops: ctx.ops, sessionId: ctx.sessionId };
}
type Ctx = ReturnType<typeof actionCtx>;
function ops(ctx: unknown): Ctx {
  return ctx as Ctx;
}

/** TOTP step-up: proves a recent second factor before a sensitive action. */
export const stepUp = action(
  { name: 'auth.step-up', input: StepUpInput, audit: { ...audit, target: () => 'session' } },
  async (input, ctx) => {
    const c = ops(ctx);
    const [row] = await c.ops.db.query<{ totp_secret: string }>(sql`SELECT totp_secret FROM staff WHERE id = ${c.user.id}`);
    if (!row) throw new HttpError(401, 'Unauthorized');
    const secret = await decryptField(c.ops.keyring, 'staff', 'totp_secret', row.totp_secret);
    if (!(await c.ops.auth.mfa!.verify(secret, input.code))) throw new HttpError(403, 'That code is not valid (or was already used).');
    return { session: markStepUp(c.session as StepUpSession, 'totp') };
  },
);

/** Reveal one customer's PII for 5 minutes, for this session only. */
export const revealCustomer = action(
  {
    name: 'customers.reveal', input: CustomerRef, permission: 'customers.reveal', permissions, stepUp: true,
    audit: { ...audit, target: (i) => `customers/${i.id}`, after: () => ({ revealed: true }) },
  },
  async (input, ctx) => {
    const c = ops(ctx);
    const customer = await getCustomer(c.ops.db, c.ops.keyring, input.id);
    if (!customer) throw new HttpError(404, 'Customer not found');
    if (customer.erased_at) throw new HttpError(410, 'This customer was erased');
    await grantReveal(c.ops.kv, c.sessionId, input.id);
    return { id: input.id };
  },
);

/** GDPR Art. 15 export: everything we hold about one customer, as JSON. */
export const exportCustomer = action(
  {
    name: 'customers.export', input: CustomerRef, permission: 'customers.export', permissions, stepUp: true,
    audit: { ...audit, target: (i) => `customers/${i.id}`, after: (r: ExportResult) => ({ records: r.records.length }) },
  },
  async (input, ctx) => {
    const c = ops(ctx);
    if (!(await getCustomer(c.ops.db, c.ops.keyring, input.id))) throw new HttpError(404, 'Customer not found');
    return gdprFor(c.ops.db, c.ops.keyring).exportData(input.id);
  },
);

/** GDPR Art. 17 erasure. Destructive: the form makes the user type the phrase. */
export const ERASE_PHRASE = 'erase customer';
export const eraseCustomerAction = action(
  {
    name: 'customers.erase', input: CustomerRef, permission: 'customers.erase', permissions, stepUp: true, confirm: ERASE_PHRASE,
    audit: { ...audit, target: (i) => `customers/${i.id}`, after: (r: EraseResult) => ({ purged: r.purgedSources.join(','), retained: r.retainedSources.join(',') }) },
  },
  async (input, ctx) => {
    const c = ops(ctx);
    if (!(await getCustomer(c.ops.db, c.ops.keyring, input.id))) throw new HttpError(404, 'Customer not found');
    return eraseCustomer(c.ops.db, c.ops.keyring, input.id);
  },
);

export const requestRefundAction = action(
  {
    name: 'refunds.request', input: RefundRequestInput, permission: 'refunds.request', permissions,
    audit: { ...audit, target: (_i, r?: RefundRow) => (r ? `refunds/${r.id}` : undefined), after: (r: RefundRow) => ({ order_id: r.order_id, amount: r.amount.toDecimal(), status: r.status }) },
  },
  async (input, ctx) => {
    const c = ops(ctx);
    const allowed = c.user.role === 'admin' || (await c.ops.flags.isEnabled('refunds.self-service', { tenant: TENANT, user: c.user }));
    if (!allowed) throw new HttpError(403, 'Refund requests are limited to admins right now (flag refunds.self-service is off).');
    return requestRefund(c.ops.db, c.user, input);
  },
);

/** Approve or reject: needs `refunds.decide`, a recent step-up, and to be a different person than the requester. */
export const decideRefundAction = action(
  {
    name: 'refunds.decide', input: RefundDecisionInput, permission: 'refunds.decide', permissions, stepUp: true,
    audit: {
      ...audit,
      target: (i) => `refunds/${i.id}`,
      before: async (i, ctx) => {
        const r = await getRefund(ops(ctx).ops.db, i.id);
        return r ? { status: r.status } : null;
      },
      after: (r: DecideResult) => ({ status: r.refund.status, order_status: r.order.status }),
    },
  },
  async (input, ctx) => decideRefund(ops(ctx).ops.db, ops(ctx).user, input),
);

export const setFlagAction = action(
  {
    name: 'flags.set', input: FlagInput, permission: 'flags.manage', permissions, stepUp: true,
    audit: { ...audit, target: (i) => `flags/${i.flag}`, after: (_r, i) => ({ enabled: i.enabled }) },
  },
  async (input, ctx) => {
    if (!isFlagName(input.flag)) throw new HttpError(404, 'Unknown flag');
    await ops(ctx).ops.flags.set(input.flag, { tenant: TENANT }, input.enabled === 'on');
    return { flag: input.flag, enabled: input.enabled };
  },
);
