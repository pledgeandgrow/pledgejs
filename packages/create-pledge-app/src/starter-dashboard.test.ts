import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The starter reads cookies through pledgestack/server; a mutable jar stands in.
const jar: Record<string, string> = {};
vi.mock('pledgestack/server', async () => {
  const { safeValidate, untrusted, validate } = await import('pledgestack-shared');
  return {
    safeValidate, untrusted, validate,
    cookie: (name: string, schema: Parameters<typeof safeValidate>[0]) => {
      const r = safeValidate(schema, untrusted(jar[name], 'text'));
      return name in jar && r.ok ? r.value : undefined;
    },
    cookies: (setter?: (j: { set(n: string, v: string): void }) => void) => {
      if (setter) setter({ set: (n, v) => { jar[n] = v; } });
      return Promise.resolve(jar);
    },
  };
});

/** Migrations are read from the folder the app runs in. */
function inStarter(template: string) {
  const before = process.cwd();
  beforeAll(() => process.chdir(fileURLToPath(new URL(`../templates/${template}`, import.meta.url))));
  afterAll(() => process.chdir(before));
}

describe('dashboard starter end-to-end (ROADMAP goal 83)', () => {
  inStarter('dashboard');
  it('lists seeded orders, enforces roles on refunds and records an audited diff', async () => {
    const { createOrder, refundOrder } = await import('../templates/dashboard/app/lib/actions');
    const { auditSink, getDb, orders, requireContext } = await import('../templates/dashboard/app/lib/app');
    const { ordersTable } = await import('../templates/dashboard/app/orders/table');
    const { loadTable } = await import('pledgestack/kit');

    const admin = await requireContext();
    const page = await loadTable(orders(await getDb()), admin.tenant, ordersTable.parse({ sort: 'total', dir: 'desc', q: 'a' }), { searchFields: ['customer'] });
    expect(page.rows.map((r) => r.customer)).toEqual(['Anna Liu', 'Sarah Kim', 'James Martinez', 'Emma Davis']);

    // A client-sent status is ignored: new orders always start pending.
    const created = await createOrder.run({ customer: 'Zed Ng', email: 'zed@example.com', total: '12.50', status: 'paid' } as never, admin);
    expect(created.ok).toBe(true);
    expect(created.ok && (created.data as { status: string }).status).toBe('pending');
    const bad = await createOrder.run({ customer: 'Z', email: 'nope', total: '1.234' }, admin);
    expect(bad).toMatchObject({ ok: false, status: 422 });

    const id = created.ok ? (created.data as { id: string }).id : '';
    // Stand in for the payment provider confirming the order.
    await orders(await getDb()).update(admin.tenant, id, { status: 'paid' });
    jar.demo_role = 'viewer';
    const viewer = await requireContext();
    expect(await refundOrder.run({ id }, viewer)).toMatchObject({ ok: false, status: 403 });
    delete jar.demo_role;
    expect(await refundOrder.run({ id }, admin)).toMatchObject({ ok: true });
    expect(await refundOrder.run({ id }, admin)).toMatchObject({ ok: false, status: 409 });

    const refund = auditSink.events.find((e) => e.action === 'orders.refund' && e.outcome === 'success')!;
    expect(refund).toMatchObject({ actor: 'demo-admin', target: `orders/${id}` });
    expect(refund.diff?.status).toEqual({ from: 'paid', to: 'refunded' });
    // PII never lands in the audit log.
    expect(JSON.stringify(auditSink.events)).not.toContain('zed@example.com');
  });
});
