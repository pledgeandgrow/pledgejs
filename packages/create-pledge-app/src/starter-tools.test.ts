import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { issueCsrfToken } from 'pledgestack/kit';

// The starters read cookies through pledgestack/server; a mutable jar stands in.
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
    clientIp: () => '203.0.113.9',
  };
});
afterEach(() => { for (const k of Object.keys(jar)) delete jar[k]; vi.unstubAllEnvs(); });

const token = () => (jar.__pledge_csrf ??= issueCsrfToken().token);

/** A form post, as a script sends it (JSON answers) or as a browser without JavaScript does (`page`). */
function post(path: string, fields: Record<string, string>, opts: { page?: boolean; csrf?: string } = {}): Request {
  const csrf = token();
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: opts.csrf ?? csrf, ...fields }),
    headers: { cookie: `__pledge_csrf=${csrf}`, accept: opts.page ? 'text/html,application/xhtml+xml' : 'application/json', ...(opts.page ? {} : { 'x-pledge-form': '1' }) },
  });
}
const flash = () => JSON.parse(jar.flash || '{}') as { ok?: string; error?: string; errors?: Record<string, string>; values?: Record<string, unknown> };

/** Migrations are read from the folder the app runs in. */
function inStarter(template: string) {
  const before = process.cwd();
  beforeAll(() => process.chdir(fileURLToPath(new URL(`../templates/${template}`, import.meta.url))));
  afterAll(() => process.chdir(before));
}

describe('admin starter: who may do what', () => {
  inStarter('admin');
  const routes = async () => ({
    role: await import('../templates/admin/app/api/users/role/route'),
    tenants: await import('../templates/admin/app/api/tenants/route'),
    settings: await import('../templates/admin/app/api/settings/route'),
    exports: await import('../templates/admin/app/api/audit/export/route'),
    app: await import('../templates/admin/app/lib/app'),
  });

  it('lets only an admin make an admin, or change one', async () => {
    const { role, app } = await routes();
    const roleOf = async (id: string) => (await (await app.users()).get((await app.requireContext()).tenant, id))?.role;
    jar.demo_role = 'manager';
    expect((await role.POST(post('/api/users/role', { id: 'u-alan', role: 'admin' }))).status).toBe(403);
    expect(await roleOf('u-alan')).toBe('viewer');
    expect((await role.POST(post('/api/users/role', { id: 'u-alan', role: 'manager' }))).status).toBe(200);
    jar.demo_role = 'admin';
    expect((await role.POST(post('/api/users/role', { id: 'u-alan', role: 'admin' }))).status).toBe(200);
    jar.demo_role = 'manager';
    expect((await role.POST(post('/api/users/role', { id: 'u-alan', role: 'viewer' }))).status).toBe(403);
    expect(await roleOf('u-alan')).toBe('admin');
  });

  it('refuses a second tenant with the same name, and a blank one, with a message on the page', async () => {
    const { tenants } = await routes();
    jar.demo_role = 'operator';
    const res = await tenants.POST(post('/api/tenants', { name: ' globex ', plan: 'free' }, { page: true }));
    expect([res.status, res.headers.get('location')]).toEqual([303, '/tenants']);
    expect(flash().error).toBe('There is already a tenant with this name.');
    expect((await tenants.POST(post('/api/tenants', { name: '   ', plan: 'free' }))).status).toBe(422);
  });

  it('switches the audit export and the 90 days on with the feature flags, and records it', async () => {
    const { settings, exports, app } = await routes();
    const ctx = await app.requireContext();
    const get = () => exports.GET(new Request('http://localhost/api/audit/export?format=csv'));
    expect((await get()).status).toBe(404);
    expect(await app.auditDays(ctx)).toBe(30);
    const saved = await settings.POST(post('/api/settings', {
      org_name: 'Acme', support_email: 'help@acme.example', 'flag:reports.export': 'on', 'flag:audit.retention-90d': 'on',
    }, { page: true }));
    expect(saved.headers.get('location')).toBe('/settings?saved=1');
    expect(await app.auditDays(ctx)).toBe(90);
    const csv = await get();
    expect(csv.headers.get('content-disposition')).toContain('audit-log.csv');
    expect(await csv.text()).toContain('flags.update');
    // An event of another tenant, or older than the window, is not in it.
    app.auditSink().events.push({ ...app.auditSink().events[0], tenant: 'globex', action: 'secret.globex' });
    app.auditSink().events.push({ ...app.auditSink().events[0], at: '2020-01-01T00:00:00.000Z', action: 'old.event' });
    const actions = (await app.auditEvents(ctx)).map((e) => e.action);
    expect(actions).not.toContain('secret.globex');
    expect(actions).not.toContain('old.event');
    jar.demo_role = 'viewer';
    expect((await get()).status).toBe(403);
  });
});

describe('shop starter: stock, cart and payments', () => {
  inStarter('ecommerce');
  const load = async () => ({
    cart: await import('../templates/ecommerce/app/api/cart/route'),
    update: await import('../templates/ecommerce/app/api/cart/update/route'),
    checkout: await import('../templates/ecommerce/app/api/checkout/route'),
    pay: await import('../templates/ecommerce/app/api/checkout/test/route'),
    stock: await import('../templates/ecommerce/app/api/products/stock/route'),
    app: await import('../templates/ecommerce/app/lib/app'),
  });
  const stockOf = async (slug: string) => {
    const { app } = await load();
    return (await (await app.products()).list(app.STORE, { filters: { slug }, pageSize: 1 })).rows[0];
  };

  it('never sells more than there is, and puts a cancelled order back', async () => {
    vi.stubEnv('PAYMENTS_WEBHOOK_SECRET', 'whsec_test_only_0123456789abcdef');
    const { cart, checkout, pay, app } = await load();
    const { takeStock } = await import('../templates/ecommerce/app/lib/orders');
    const before = (await stockOf('running-shoes')).stock;
    await cart.POST(post('/api/cart', { slug: 'running-shoes', quantity: String(before) }));
    const mine = jar.cart;
    const res = await checkout.POST(post('/api/checkout', { email: 'a@example.com' }));
    expect((await stockOf('running-shoes')).stock).toBe(0);

    // Someone else still has them in the cart: refused, and told on the page.
    jar.cart = mine;
    const late = await checkout.POST(post('/api/checkout', { email: 'b@example.com' }, { page: true }));
    expect(late.headers.get('location')).toBe('/cart');
    expect(flash().error).toBeTruthy();
    // Two orders at the same moment cannot both take the last one either.
    expect(await takeStock(await app.getDb(), app.STORE, [{ slug: 'desk-lamp', quantity: 1 }, { slug: 'running-shoes', quantity: 1 }])).toBe(false);
    const lamps = (await stockOf('desk-lamp')).stock;
    expect(await takeStock(await app.getDb(), app.STORE, [{ slug: 'desk-lamp', quantity: lamps + 1 }])).toBe(false);
    expect((await stockOf('desk-lamp')).stock).toBe(lamps);

    const session = new URL(res.headers.get('location')!, 'http://localhost').searchParams.get('session')!;
    await pay.POST(post('/api/checkout/test', { session, outcome: 'expired' }));
    expect((await stockOf('running-shoes')).stock).toBe(before);
  });

  it('empties the cart of what was paid for, keeps what was added since', async () => {
    vi.stubEnv('PAYMENTS_WEBHOOK_SECRET', 'whsec_test_only_0123456789abcdef');
    const { cart, checkout, pay } = await load();
    await cart.POST(post('/api/cart', { slug: 'coffee-maker', quantity: '2' }));
    const res = await checkout.POST(post('/api/checkout', { email: 'a@example.com' }));
    await cart.POST(post('/api/cart', { slug: 'desk-lamp', quantity: '1' }));
    const session = new URL(res.headers.get('location')!, 'http://localhost').searchParams.get('session')!;
    await pay.POST(post('/api/checkout/test', { session, outcome: 'paid' }));
    expect(jar.cart).toBe('desk-lamp:1');
  });

  it('changes and removes cart lines', async () => {
    const { cart, update } = await load();
    await cart.POST(post('/api/cart', { slug: 'coffee-maker', quantity: '2' }));
    await update.POST(post('/api/cart/update', { slug: 'coffee-maker', quantity: '5' }));
    expect(jar.cart).toBe('coffee-maker:5');
    await update.POST(post('/api/cart/update', { slug: 'coffee-maker', quantity: '5', remove: '1' }));
    expect(jar.cart).toBe('');
    // It changes what is in the cart; it does not add.
    await update.POST(post('/api/cart/update', { slug: 'desk-lamp', quantity: '5' }));
    expect(jar.cart).toBe('');
  });

  it('lets staff set the stock and nobody else', async () => {
    const { stock } = await load();
    const { id, stock: before } = await stockOf('backpack-elite');
    const was = String(before);
    expect((await stock.POST(post('/api/products/stock', { id, was, stock: '7' }))).status).toBe(403);
    jar.demo_role = 'staff';
    expect((await stock.POST(post('/api/products/stock', { id, was, stock: '-1' }))).status).toBe(422);
    expect((await stock.POST(post('/api/products/stock', { id, was, stock: '7' }))).status).toBe(200);
    expect((await stockOf('backpack-elite')).stock).toBe(7);
  });

  it('never sends a real customer to the test payment page', async () => {
    const { testModeProvider } = await import('../templates/ecommerce/app/lib/payments');
    const { Money } = await import('pledgestack/kit');
    vi.stubEnv('NODE_ENV', 'production');
    await expect(testModeProvider.createCheckout({ total: Money.of('5.00', 'USD'), reference: 'o1', email: 'a@example.com', expiresAt: new Date() })).rejects.toMatchObject({ status: 503 });
  });
});

describe('portal starter: projects, files and invites', () => {
  inStarter('portal');
  const load = async () => ({
    projects: await import('../templates/portal/app/api/projects/route'),
    remove: await import('../templates/portal/app/api/files/delete/route'),
    upload: await import('../templates/portal/app/api/projects/[id]/files/route'),
    revoke: await import('../templates/portal/app/api/invites/revoke/route'),
    invites: await import('../templates/portal/app/lib/invites'),
    app: await import('../templates/portal/app/lib/app'),
  });

  it('lets staff open a project, and not clients', async () => {
    const { projects, app } = await load();
    const form = { name: 'Annual report', status: 'active' };
    expect((await projects.POST(post('/api/projects', form))).status).toBe(403);
    jar.demo_role = 'staff';
    expect((await projects.POST(post('/api/projects', form))).status).toBe(200);
    const ctx = await app.requireContext();
    expect((await (await app.repos()).projects.list(ctx.tenant, { q: 'Annual', searchFields: ['name'] })).total).toBe(1);
  });

  it('deletes a file for good, only for its own tenant and not for members', async () => {
    const { upload, remove, app } = await load();
    const ctx = await app.requireContext();
    const { projects, files } = await app.repos();
    const [project] = (await projects.list(ctx.tenant, { sort: 'name' })).rows;
    const body = new FormData();
    body.set('_csrf', token());
    body.set('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])], 'plan.png', { type: 'image/png' }));
    await upload.POST(new Request(`http://localhost/api/projects/${project.id}/files`, { method: 'POST', body, headers: { cookie: `__pledge_csrf=${token()}` } }));
    const stored = (await files.list(ctx.tenant, { filters: { project_id: project.id } })).rows.find((f) => f.name === 'plan.png')!;
    jar.demo_role = 'member';
    expect((await remove.POST(post('/api/files/delete', { id: stored.id }))).status).toBe(403);
    delete jar.demo_role;
    jar.demo_tenant = 'globex';
    expect((await remove.POST(post('/api/files/delete', { id: stored.id }))).status).toBe(404);
    delete jar.demo_tenant;
    expect((await remove.POST(post('/api/files/delete', { id: stored.id }))).status).toBeLessThan(400);
    expect(await files.get(ctx.tenant, stored.id)).toBeNull();
  });

  it('withdraws an invite, and a new invite replaces the old link', async () => {
    const { invites, revoke, app } = await load();
    const send = async () => {
      const ctx = { ...(await app.requireContext()), ip: '203.0.113.9', origin: 'http://localhost:3000' };
      const guard = (await invites.sendInvite.issueGuard({ csrfToken: token(), userId: ctx.user.id, ip: ctx.ip })).token;
      await new Promise((r) => setTimeout(r, 900)); // the preset's minimum fill time
      const res = await invites.sendInvite.handleRequest(post('/api/invites', { _guard: guard, email: 'sam@example.com', role: 'member' }), ctx);
      expect(res).toMatchObject({ ok: true });
      return /token=([A-Za-z0-9_-]{43})/.exec(app.inbox.messages.at(-1)!.text)![1];
    };
    const first = await send();
    const second = await send();
    expect((await invites.findInvite(first)).status).not.toBe('valid');
    const found = await invites.findInvite(second);
    expect(found.status).toBe('valid');
    const ctx = await app.requireContext();
    const [invite] = (await (await app.repos()).invites.list(ctx.tenant, { filters: { email: 'sam@example.com' } })).rows;
    expect((await revoke.POST(post('/api/invites/revoke', { id: invite.id }))).status).toBeLessThan(400);
    expect((await invites.findInvite(second)).status).not.toBe('valid');
  });
});

describe('dashboard starter: messages, numbers and tenants', () => {
  inStarter('dashboard');
  it('says what was wrong after a form without JavaScript, once', async () => {
    const orders = await import('../templates/dashboard/app/api/orders/route');
    const { takeFlash } = await import('../templates/dashboard/app/lib/flash');
    const res = await orders.POST(post('/api/orders', { customer: 'Bo Li', email: 'nope', total: '1.234' }, { page: true }));
    expect(res.status).toBe(303);
    const seen = await takeFlash();
    expect(Object.keys(seen.errors ?? {})).toEqual(expect.arrayContaining(['email', 'total']));
    expect(seen.values).toMatchObject({ customer: 'Bo Li' });
    expect(await takeFlash()).toEqual({});
    await orders.POST(post('/api/orders', { customer: 'Bo Li' }, { page: true, csrf: 'wrong' }));
    expect(flash().error).toBe('This page was open for too long. Please try again.');
  });

  it('adds up every order in SQL and keeps the audit log of other tenants out', async () => {
    const { auditEvents, auditSink, getDb, orders, orderTotals, requireContext } = await import('../templates/dashboard/app/lib/app');
    const ctx = await requireContext();
    const { total } = await orders(await getDb()).list(ctx.tenant, { pageSize: 1 });
    expect(JSON.stringify(await orderTotals(ctx.tenant), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).toContain(String(total));
    auditSink.events.push({ ...auditSink.events[0], tenant: 'globex', action: 'secret.globex' });
    expect(JSON.stringify(auditEvents(ctx.tenant))).not.toContain('secret.globex');
  });

  it('offers the demo switch in development only', async () => {
    for (const starter of ['dashboard', 'portal', 'admin', 'ecommerce']) {
      process.chdir(fileURLToPath(new URL(`../templates/${starter}`, import.meta.url)));
      const route = await import(`../templates/${starter}/app/api/demo-session/route.ts`) as { POST(r: Request): Promise<Response> };
      expect((await route.POST(post('/api/demo-session', starter === 'portal' ? { role: 'member', tenant: 'acme' } : { role: 'admin' }))).status, starter).toBe(303);
      expect((await route.POST(post('/api/demo-session', { role: 'admin' }, { csrf: 'wrong' }))).status, starter).toBe(403);
      // Unset or `staging` is not development either.
      for (const env of ['production', 'staging', '']) {
        vi.stubEnv('NODE_ENV', env);
        expect((await route.POST(post('/api/demo-session', { role: 'admin' }))).status, `${starter} ${env}`).toBe(404);
      }
      vi.unstubAllEnvs();
    }
  });
});
