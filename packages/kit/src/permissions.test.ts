import { describe, expect, it } from 'vitest';
import { createCan, definePermissions, ForbiddenError, UnauthorizedError, httpErrorResponse } from './permissions';
import { action } from './action';
import { createAuditLog, MemoryAuditSink } from './audit';

const permissions = definePermissions({
  roles: {
    admin: ['*'],
    support: ['orders.read', 'orders.refund'],
    viewer: ['orders.read'],
    billing: ['invoices.*'],
  },
});

describe('permissions (ROADMAP goal 65)', () => {
  it('can() resolves roles, wildcards and direct grants', () => {
    expect(permissions.can({ role: 'support' }, 'orders.refund')).toBe(true);
    expect(permissions.can({ role: 'viewer' }, 'orders.refund')).toBe(false);
    expect(permissions.can({ roles: ['viewer', 'billing'] }, 'invoices.void')).toBe(true);
    expect(permissions.can({ role: 'admin' }, 'anything.at.all')).toBe(true);
    expect(permissions.can({ role: 'viewer', permissions: ['orders.refund'] }, 'orders.refund')).toBe(true);
    expect(permissions.can({ role: '__proto__' }, 'orders.read')).toBe(false);
    expect(permissions.can(null, 'orders.read')).toBe(false);
  });

  it('guard() enforces the permission in a load function: 401 anonymous, 403 forbidden', async () => {
    const load = permissions.guard('orders.refund', async (ctx: { user?: { role: string } | null }, id: string) => `refund ${id}`);
    await expect(load({ user: { role: 'support' } }, 'o1')).resolves.toBe('refund o1');
    const denied = load({ user: { role: 'viewer' } }, 'o1');
    await expect(denied).rejects.toBeInstanceOf(ForbiddenError);
    await expect(load({ user: { role: 'viewer' } }, 'o1')).rejects.toMatchObject({ status: 403 });
    await expect(load({ user: null }, 'o1')).rejects.toBeInstanceOf(UnauthorizedError);
    const res = await load({ user: { role: 'viewer' } }, 'o1').catch(httpErrorResponse);
    expect((res as Response).status).toBe(403);
  });

  it('action() returns 403 before running the handler and audits the denial', async () => {
    const sink = new MemoryAuditSink();
    let ran = 0;
    const refund = action(
      { name: 'orders.refund', permission: 'orders.refund', permissions, audit: { log: createAuditLog({ sinks: [sink] }) } },
      async () => { ran++; return { id: 'o1', status: 'refunded' }; },
    );
    expect(await refund.run({}, { user: { id: 'u1', role: 'viewer' } })).toMatchObject({ ok: false, status: 403 });
    expect(await refund.run({}, {})).toMatchObject({ ok: false, status: 401 });
    expect(ran).toBe(0);
    expect(await refund.run({}, { user: { id: 'u2', role: 'support' } })).toMatchObject({ ok: true });
    expect(ran).toBe(1);
    expect(sink.events.map((e) => [e.actor, e.outcome])).toEqual([['u1', 'denied'], [null, 'denied'], ['u2', 'success']]);
  });

  it('client helper hides UI from the serialized grant list', () => {
    const grants = permissions.clientGrants({ role: 'billing' });
    expect(grants).toEqual(['invoices.*']);
    const can = createCan(grants);
    expect(can('invoices.send')).toBe(true);
    expect(can('orders.refund')).toBe(false);
  });

  it('an explicit vocabulary rejects grants of unknown permissions', () => {
    const p = definePermissions({ permissions: ['orders.read', 'orders.refund'], roles: { support: ['orders.*'], viewer: ['orders.read'] } });
    expect(p.can({ role: 'support' }, 'orders.refund')).toBe(true);
    expect(() => definePermissions({ permissions: ['orders.read'], roles: { x: ['orders.raed' as 'orders.read'] } })).toThrow(/unknown permission/);
  });

  it('rejects malformed permission names at definition time', () => {
    expect(() => definePermissions({ roles: { x: ['orders refund' as 'a'] } })).toThrow(/invalid permission/);
  });
});
