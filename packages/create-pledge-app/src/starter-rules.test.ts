/** Rules an app with real customers depends on: who sees what, whose money it is, and what production starts with. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantScope } from 'pledgestack/kit';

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
    csrfToken: () => Promise.resolve('0'.repeat(64)),
    clientIp: () => '203.0.113.9',
  };
});

// This package has no React of its own; an app gets it from its package.json.
const { fromCli } = vi.hoisted(() => ({
  fromCli: async (name: string) => (await import('node:module')).createRequire(new URL('../../cli/package.json', import.meta.url))(name) as Record<string, unknown>,
}));
vi.mock('react/jsx-dev-runtime', () => fromCli('react/jsx-dev-runtime'));
vi.mock('react/jsx-runtime', () => fromCli('react/jsx-runtime'));
vi.mock('react', async () => { const react = await fromCli('react'); return { ...react, default: react }; });

vi.mock('pledgestack/client', () => import('../../client/src/index'));

const TEMPLATES = fileURLToPath(new URL('../templates', import.meta.url));
const repository = process.cwd();
const SECRET = 'whsec_test_only_0123456789abcdef';

/** Every test gets a new process, as far as the starter can tell: no modules, no database. */
function start(template: string) {
  process.chdir(join(TEMPLATES, template));
  vi.resetModules();
  const g = globalThis as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(g)) if (/^__pledge(Shop|Portal|Dashboard|TestCheckout)/.test(String(key)) || key === Symbol.for('pledge.admin-starter')) delete g[key];
}
beforeEach(() => { vi.stubEnv('PAYMENTS_WEBHOOK_SECRET', SECRET); });
afterEach(() => { for (const k of Object.keys(jar)) delete jar[k]; vi.unstubAllEnvs(); vi.useRealTimers(); });
afterAll(() => process.chdir(repository));

async function post(path: string, fields: Record<string, string>, opts: { page?: boolean; headers?: Record<string, string> } = {}): Promise<Request> {
  const { issueCsrfToken } = await import('pledgestack/kit');
  const csrf = (jar.__pledge_csrf ??= issueCsrfToken().token);
  return new Request(`http://localhost${path}`, {
    method: 'POST', body: new URLSearchParams({ _csrf: csrf, ...fields }),
    headers: { cookie: `__pledge_csrf=${csrf}`, accept: opts.page ? 'text/html' : 'application/json', ...(opts.page ? {} : { 'x-pledge-form': '1' }), ...opts.headers },
  });
}

/** The text and links of a server-rendered page. */
async function html(element: unknown): Promise<string> {
  const { renderToReadableStream } = createRequire(new URL('../../cli/package.json', import.meta.url))('react-dom/server') as { renderToReadableStream(e: never): Promise<ReadableStream & { allReady: Promise<void> }> };
  const stream = await renderToReadableStream(element as never);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '').replaceAll('&amp;', '&');
}

describe('shop: what a payment event does to its order', () => {
  const shop = async () => {
    start('ecommerce');
    const app = await import('../templates/ecommerce/app/lib/app');
    const { placeOrder } = await import('../templates/ecommerce/app/lib/orders');
    const { Money, stripeSignatureHeader } = await import('pledgestack/kit');
    const { POST } = await import('../templates/ecommerce/app/api/webhooks/payments/route');
    let events = 0;
    const lamps = async () => (await (await app.products()).list(app.STORE, { filters: { slug: 'desk-lamp' } })).rows[0].stock;
    return {
      app, lamps,
      full: await lamps(),
      place: async (quantity = 2) => (await placeOrder(await app.getDb(), app.STORE, [{ slug: 'desk-lamp', name: 'Desk Lamp', quantity, unit: { amount: '39.99', currency: 'USD' } }], {
        email: 'a@example.com', total: Money.of('79.98', 'USD'), refunded: Money.zero('USD'),
        reserved_until: new Date(Date.now() + 60_000).toISOString(), placed_at: new Date().toISOString(),
      }))!.id,
      order: async (id: string) => (await (await app.orders()).get(app.STORE, id))!,
      /** Signed and with a new id, as the provider would send it. */
      send: async (type: string, object: Record<string, unknown>) => {
        const body = JSON.stringify({ id: `evt_${++events}`, object: 'event', type, data: { object } });
        const res = await POST(new Request('http://localhost/api/webhooks/payments', { method: 'POST', body, headers: { 'stripe-signature': stripeSignatureHeader(body, SECRET, Math.floor(Date.now() / 1000)) } }));
        expect(res.status).toBe(200);
      },
    };
  };
  const session = (order: string, more: Record<string, unknown>) => ({ object: 'checkout.session', client_reference_id: order, payment_intent: 'pi_1', amount_total: 7998, currency: 'usd', ...more });
  const charge = (more: Record<string, unknown>) => ({ object: 'charge', payment_intent: 'pi_1', amount: 7998, metadata: {}, ...more });

  it('counts an order as paid only once the money is there', async () => {
    const s = await shop();
    const id = await s.place();
    await s.send('checkout.session.completed', session(id, { payment_status: 'unpaid' }));
    expect((await s.order(id)).status).toBe('processing');
    await s.send('checkout.session.async_payment_succeeded', session(id, { payment_status: 'paid' }));
    expect((await s.order(id)).status).toBe('paid');
    // The first one again, late: it does not undo the payment.
    await s.send('checkout.session.completed', session(id, { payment_status: 'unpaid' }));
    expect((await s.order(id)).status).toBe('paid');
  });

  it('puts the products back once when a delayed payment fails', async () => {
    const s = await shop();
    const id = await s.place();
    await s.send('checkout.session.completed', session(id, { payment_status: 'unpaid' }));
    expect(await s.lamps()).toBe(s.full - 2);
    for (let i = 0; i < 2; i++) await s.send('checkout.session.async_payment_failed', session(id, { payment_status: 'unpaid' }));
    expect((await s.order(id)).status).toBe('failed');
    expect(await s.lamps()).toBe(s.full);
  });

  it('finds the order of a refund, which names no checkout, and tells part from all', async () => {
    const s = await shop();
    const id = await s.place();
    await s.send('checkout.session.completed', session(id, { payment_status: 'paid' }));
    await s.send('charge.refunded', charge({ amount_refunded: 1000, refunded: false }));
    expect(await s.order(id)).toMatchObject({ status: 'paid' });
    expect((await s.order(id)).refunded.toDecimal()).toBe('10.00');
    await s.send('charge.refunded', charge({ amount_refunded: 7998, refunded: true }));
    expect((await s.order(id)).status).toBe('refunded');
    // The older event again: nothing goes back.
    await s.send('charge.refunded', charge({ amount_refunded: 1000, refunded: false }));
    expect((await s.order(id)).refunded.toDecimal()).toBe('79.98');
    expect((await s.order(id)).status).toBe('refunded');
  });

  it('takes a refund that arrives before the payment it belongs to', async () => {
    const s = await shop();
    const id = await s.place();
    await s.send('charge.refunded', charge({ amount_refunded: 7998, refunded: true, metadata: { order_id: id } }));
    await s.send('checkout.session.completed', session(id, { payment_status: 'paid' }));
    expect((await s.order(id)).status).toBe('refunded');
  });

  it('keeps an order that is paid after it was given up, and takes its products again', async () => {
    const s = await shop();
    const id = await s.place();
    await s.send('checkout.session.expired', session(id, { payment_status: 'unpaid', payment_intent: null }));
    expect(await s.lamps()).toBe(s.full);
    await s.send('checkout.session.completed', session(id, { payment_status: 'paid' }));
    expect((await s.order(id)).status).toBe('paid');
    expect(await s.lamps()).toBe(s.full - 2);
  });

  const adminPage = async () => {
    jar.demo_role = 'admin';
    const { default: Orders } = await import('../templates/ecommerce/app/admin/orders/page');
    return html(await Orders({}));
  };
  const customerPage = async (id: string) => {
    delete jar.demo_role;
    jar.orders = id;
    const { default: Order } = await import('../templates/ecommerce/app/orders/[id]/page');
    return html(await Order({ params: { id } }));
  };

  it('does not take a wrong amount, a wrong currency or no amount for a payment, and shows it to staff', async () => {
    const s = await shop();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const audit = vi.spyOn(s.app.auditLog, 'record');
    for (const [more, said] of [
      [{ amount_total: 1 }, 'Received $0.01, but the order costs $79.98.'],
      [{ amount_total: 7999 }, 'Received $79.99, but'],
      [{ currency: 'jpy' }, 'Received 7998 of the smallest unit of JPY, but'],
      [{ amount_total: null }, 'Received an unknown amount, but'],
      [{ currency: undefined }, 'Received an unknown amount, but'],
    ] as const) {
      for (const type of ['checkout.session.completed', 'checkout.session.async_payment_succeeded']) {
        const id = await s.place(1);
        const before = await s.lamps();
        log.mockClear();
        for (let i = 0; i < 2; i++) await s.send(type, session(id, { payment_status: 'paid', ...more }));
        const order = await s.order(id);
        expect(order.status, JSON.stringify(more)).toBe('processing');
        expect(order.problem).toContain(said);
        // Once in the log and in the audit log, although the event came twice.
        expect(log.mock.calls.map(String)).toEqual([expect.stringContaining(`Check order ${id}: ${said}`)]);
        expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'orders.wrong-amount', target: `orders/${id}`, outcome: 'error' }));
        const page = await adminPage();
        expect(page).toContain('Orders to check');
        expect(page).toContain(`<li data-problem="${id}"><a href="/orders/${id}">Order ${id.slice(0, 8)}</a>: ${said}`);
        // Its money is here, so it is not given up like one that nobody paid.
        vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
        expect(await s.lamps()).toBe(before);
        vi.useRealTimers();
        const seen = await customerPage(id);
        expect(seen).toContain('the shop has to check this order');
        expect(seen).not.toContain('Received');
      }
    }
  });

  it('counts nothing to pay as paid for a free order only', async () => {
    const s = await shop();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { Money, sql } = await import('pledgestack/kit');
    const nothing = { payment_status: 'no_payment_required', payment_intent: null, amount_total: 0 };
    // A discount of 100 % that only the provider knows of: staff decide.
    const discounted = await s.place(1);
    await s.send('checkout.session.completed', session(discounted, nothing));
    expect(await s.order(discounted)).toMatchObject({ status: 'processing', problem: expect.stringContaining('Received $0.00, but the order costs $79.98.') });
    const free = await s.place(1);
    await (await s.app.getDb()).execute(sql`UPDATE orders SET total = ${Money.zero('USD').minor} WHERE tenant_id = 'shop' AND id = ${free}`);
    await s.send('checkout.session.completed', session(free, nothing));
    expect(await s.order(free)).toMatchObject({ status: 'paid', problem: undefined });
    // Without a payment there is nothing to refund.
    expect(await adminPage()).not.toContain(`Refund order ${free.slice(0, 8)}`);
  });

  it('tells staff about an order that is paid but sold out, until it is refunded', async () => {
    const s = await shop();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await s.place(2);
    await s.send('checkout.session.expired', session(id, { payment_status: 'unpaid', payment_intent: null }));
    expect(await adminPage()).not.toContain('Orders to check');
    await s.place(s.full);
    await s.send('checkout.session.completed', session(id, { payment_status: 'paid' }));
    expect(await s.order(id)).toMatchObject({ status: 'paid', problem: expect.stringContaining('sold out') });
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`Check order ${id}: Paid after its time was up`));
    expect(await adminPage()).toContain(`data-problem="${id}"`);
    expect(await s.lamps()).toBe(0);
    await s.send('charge.refunded', charge({ amount_refunded: 7998, refunded: true }));
    expect(await s.order(id)).toMatchObject({ status: 'refunded', problem: undefined });
    expect(await adminPage()).not.toContain('Orders to check');
  });

  it('refunds only what is left after a partial refund', async () => {
    const s = await shop();
    const { testModeProvider } = await import('../templates/ecommerce/app/lib/payments');
    const { POST } = await import('../templates/ecommerce/app/api/orders/refund/route');
    const id = await s.place();
    await s.send('checkout.session.completed', session(id, { payment_status: 'paid' }));
    await s.send('charge.refunded', charge({ amount_refunded: 1000, refunded: false }));
    const refund = vi.spyOn(testModeProvider, 'refund');
    jar.demo_role = 'admin';
    expect((await POST(await post('/api/orders/refund', { id }))).status).toBe(200);
    expect(refund.mock.calls[0][0].amount.toDecimal()).toBe('69.98');
    expect((await s.order(id)).status).toBe('refunded');
  });

  it('gives products back when nobody paid in time, without a restart or a message', async () => {
    const s = await shop();
    const id = await s.place();
    expect(await s.lamps()).toBe(s.full - 2);
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
    expect(await s.lamps()).toBe(s.full);
    expect((await s.order(id)).status).toBe('failed');
  });
});

describe('shop: cart, checkout and staff', () => {
  const load = async () => {
    start('ecommerce');
    const app = await import('../templates/ecommerce/app/lib/app');
    const { Money } = await import('pledgestack/kit');
    const add = async (n: number) => {
      const repo = await app.products();
      for (let i = 0; i < n; i++) await repo.create(app.STORE, { slug: `item-${i}`, name: `Item ${i} ${'x'.repeat(100)}`, category: 'home', price: Money.of('1.00', 'USD'), stock: 5 });
    };
    const product = async (slug: string) => (await (await app.products()).list(app.STORE, { filters: { slug } })).rows[0];
    return { app, add, product };
  };

  it('finds the products of a cart in a large shop, and sells 20 different ones at once', async () => {
    const { app, add } = await load();
    await add(230);
    const { POST } = await import('../templates/ecommerce/app/api/checkout/route');
    jar.cart = Array.from({ length: 20 }, (_, i) => `item-${229 - i}:1`).join(',');
    const res = await POST(await post('/api/checkout', { email: 'a@example.com' }));
    expect(res.headers.get('location')).toMatch(/^\/checkout\/test\?session=/);
    const { rows } = await (await app.orders()).list(app.STORE, {});
    expect(rows[0].total.toDecimal()).toBe('20.00');
    expect(JSON.parse(rows[0].lines)).toHaveLength(20);
  });

  it('says so when a product in the cart is gone', async () => {
    const { product } = await load();
    const { priceCart } = await import('../templates/ecommerce/app/lib/cart');
    const cart = new Map([['desk-lamp', 1], ['no-longer-sold', 1]]);
    expect(priceCart(cart, [await product('desk-lamp')])).toMatchObject({ changed: true, lines: [{ quantity: 1 }] });
  });

  it('shows every product, page by page', async () => {
    const { add } = await load();
    await add(130);
    const { default: Catalog } = await import('../templates/ecommerce/app/page');
    const seen = new Set<string>();
    for (const page of ['1', '2', '3', '4', '5', '6']) for (const [, slug] of (await html(await Catalog({ searchParams: { page } }))).matchAll(/href="\/products\/([^"]+)"/g)) seen.add(slug);
    expect(seen.size).toBe(136);
  });

  it('keeps the stock when the order cannot be stored', async () => {
    const { app, product } = await load();
    const { placeOrder } = await import('../templates/ecommerce/app/lib/orders');
    const { Money } = await import('pledgestack/kit');
    const before = (await product('desk-lamp')).stock;
    await expect(placeOrder(await app.getDb(), app.STORE, [{ slug: 'desk-lamp', name: 'Desk Lamp', quantity: 1, unit: { amount: '39.99', currency: 'USD' } }], {
      email: 'not an address', total: Money.of('39.99', 'USD'), refunded: Money.zero('USD'), reserved_until: 'now', placed_at: 'now',
    })).rejects.toThrow();
    expect((await product('desk-lamp')).stock).toBe(before);
  });

  it('does not overwrite a sale with a stock level counted before it', async () => {
    const { app, product } = await load();
    const { takeStock } = await import('../templates/ecommerce/app/lib/orders');
    const { POST } = await import('../templates/ecommerce/app/api/products/stock/route');
    const { id, stock } = await product('desk-lamp');
    await takeStock(await app.getDb(), app.STORE, [{ slug: 'desk-lamp', quantity: 3 }]);
    jar.demo_role = 'staff';
    expect((await POST(await post('/api/products/stock', { id, was: String(stock), stock: '100' }))).status).toBe(409);
    expect((await product('desk-lamp')).stock).toBe(stock - 3);
    expect((await POST(await post('/api/products/stock', { id, was: String(stock - 3), stock: '100' }))).status).toBe(200);
  });

  it('lets staff add a product, once, with a price', async () => {
    const { product } = await load();
    const { POST } = await import('../templates/ecommerce/app/api/products/route');
    const form = { name: 'Café Table, 60 cm', category: 'home', price: '89.50', stock: '4' };
    expect((await POST(await post('/api/products', form))).status).toBe(403);
    jar.demo_role = 'staff';
    expect((await POST(await post('/api/products', form))).status).toBe(200);
    expect(await product('cafe-table-60-cm')).toMatchObject({ name: 'Café Table, 60 cm', stock: 4 });
    expect((await POST(await post('/api/products', form))).status).toBe(409);
    expect((await POST(await post('/api/products', { ...form, name: 'Free Table', price: '0' }))).status).toBe(422);
    expect((await POST(await post('/api/products', { ...form, name: '桌子' }))).status).toBe(422);
  });
});

describe('admin: two customers and the people who run the platform', () => {
  const load = async () => {
    start('admin');
    return import('../templates/admin/app/lib/app');
  };
  const PAGES = ['tenants', 'jobs'] as const;
  const open = async (page: (typeof PAGES)[number]) => {
    const { default: Page } = await import(`../templates/admin/app/${page}/page.tsx`) as { default: (p: { searchParams: Record<string, string> }) => Promise<unknown> };
    return Page({ searchParams: {} });
  };

  it('shows tenants and jobs to platform operators only, whatever the role', async () => {
    await load();
    const { default: Overview } = await import('../templates/admin/app/page');
    const tenants = await import('../templates/admin/app/api/tenants/route');
    const retry = await import('../templates/admin/app/api/jobs/retry/route');
    for (const role of ['admin', 'manager', 'viewer']) {
      jar.demo_role = role;
      for (const page of PAGES) await expect(open(page), `${role} ${page}`).rejects.toMatchObject({ status: 403 });
      expect((await tenants.POST(await post('/api/tenants', { name: 'Initech', plan: 'free' }))).status, role).toBe(403);
      expect((await retry.POST(await post('/api/jobs/retry', { id: 'job-q3-export' }))).status, role).toBe(403);
      const overview = await html(await Overview());
      expect(overview).not.toMatch(/Tenants|Failed jobs/);
      expect(overview).toContain('Members');
    }
    jar.demo_role = 'operator';
    expect(await html(await Overview())).toMatch(/Tenants[\s\S]*Failed jobs/);
    expect(await html(await open('tenants'))).toContain('Globex');
    expect(await html(await open('jobs'))).toContain('job-q3-export');
    expect((await tenants.POST(await post('/api/tenants', { name: 'Initech', plan: 'free' }))).status).toBe(200);
  });

  it('gives an admin of a customer nothing across tenants', async () => {
    const app = await load();
    const { permissions, platformPermissions, PLATFORM_PERMISSIONS, OPERATOR_TENANT } = await import('../templates/admin/app/lib/permissions');
    for (const tenantId of ['acme', 'globex', 'platform']) {
      const user = { id: 'x', role: 'admin' as const, tenantId, permissions: platformPermissions({ tenantId, role: 'admin' }) };
      for (const p of PLATFORM_PERMISSIONS) expect(permissions.can(user, p), `${tenantId} ${p}`).toBe(false);
      expect(permissions.can(user, 'users.manage')).toBe(true);
    }
    expect(platformPermissions({ tenantId: OPERATOR_TENANT, role: 'viewer' })).toEqual(['tenants.read']);
    // The members of one tenant never include those of another.
    const names = async (tenant: TenantScope) => (await (await app.users()).list(tenant, {})).rows.map((u) => u.name);
    const { tenantScope } = await import('pledgestack/kit');
    expect(await names(tenantScope('acme'))).not.toContain('Mary Jackson');
    expect(await names(tenantScope('globex'))).toEqual(['Mary Jackson']);
  });

  it('sends the notification about a failed job to the operator, not to a customer', async () => {
    const app = await load();
    await app.getDb();
    const titles = async () => {
      const ctx = await app.requireContext();
      return (await app.notifications.inbox(ctx, { limit: 10 })).items.map((n) => n.title);
    };
    expect(await titles()).not.toContain('Report export failed');
    jar.demo_role = 'operator';
    expect(await titles()).toContain('Report export failed');
  });

  it('returns to a fixed page after "mark read"', async () => {
    await load();
    const { POST } = await import('../templates/admin/app/api/notifications/read/route');
    const res = await POST(await post('/api/notifications/read', { all: '1' }, { page: true, headers: { referer: 'http://localhost//evil.example/x' } }));
    expect([res.status, res.headers.get('location')]).toEqual([303, '/']);
  });
});

describe('dashboard: refunds', () => {
  it('lets one of two refunds at the same moment win', async () => {
    start('dashboard');
    const { refundOrder } = await import('../templates/dashboard/app/lib/actions');
    const { getDb, orders, requireContext } = await import('../templates/dashboard/app/lib/app');
    const ctx = await requireContext();
    const [paid] = (await orders(await getDb()).list(ctx.tenant, { filters: { status: 'paid' } })).rows;
    const results = await Promise.all([1, 2].map(() => refundOrder.run({ id: paid.id }, ctx)));
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
  });
});

describe('portal: files, lists and invites', () => {
  const load = async () => {
    start('portal');
    const app = await import('../templates/portal/app/lib/app');
    const ctx = await app.requireContext();
    return { app, ctx, repos: await app.repos() };
  };

  it('downloads a file under the name it was uploaded with, and nothing more', async () => {
    const { app, ctx, repos } = await load();
    const { signDownloadUrl } = await import('pledgestack/kit');
    const { GET } = await import('../templates/portal/app/files/[...key]/route');
    const stored = await app.uploaderFor(ctx.tenant).accept(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])], 'x.png', { type: 'image/png' }));
    const name = 'Übersicht "Q3"\r\nx: y; 100%.png';
    await repos.files.create(ctx.tenant, { project_id: 'p', name, storage_key: stored.key, size: 9, uploaded_at: 'now', uploaded_by: 'u' });
    const res = await GET(new Request(`http://localhost${signDownloadUrl(stored.key, { secret: app.downloadSecret(), tenant: ctx.tenant })}`));
    expect(res.headers.get('content-disposition')).toBe(
      "inline; filename=\"_bersicht _Q3___x: y; 100_.png\"; filename*=UTF-8''%C3%9Cbersicht%20%22Q3%22__x%3A%20y%3B%20100%25.png",
    );
    const guess = await GET(new Request(`http://localhost/files/${stored.key}`));
    expect([guess.status, guess.headers.get('content-disposition')]).toEqual([403, null]);
  });

  it('shows all projects, files and invites, page by page', async () => {
    const { ctx, repos } = await load();
    const [{ id }] = (await repos.projects.list(ctx.tenant, {})).rows;
    for (let i = 0; i < 120; i++) {
      await repos.projects.create(ctx.tenant, { name: `Project no ${i}.`, status: 'active' });
      await repos.files.create(ctx.tenant, { project_id: id, name: `File no ${i}.`, storage_key: `acme/${i}.png`, size: 1, uploaded_at: String(i), uploaded_by: 'u' });
      await repos.invites.create(ctx.tenant, { email: `no-${i}.@example.com`, role: 'member', token_hash: String(i).padStart(64, '0'), expires_at: '2999-01-01T00:00:00.000Z' });
    }
    const { default: Projects } = await import('../templates/portal/app/projects/page');
    const { default: Project, input: projectInput } = await import('../templates/portal/app/projects/[id]/page');
    const { default: Team } = await import('../templates/portal/app/team/page');
    const { default: Home } = await import('../templates/portal/app/page');
    for (const [what, page] of [
      ['projects', (searchParams: Record<string, string>) => Projects({ searchParams })],
      ['files', (searchParams: Record<string, string>) => Project({ params: { id }, searchParams: projectInput.searchParams.parse(searchParams) })],
      ['invites', (searchParams: Record<string, string>) => Team({ searchParams })],
    ] as const) {
      const all = (await Promise.all(['1', '2', '3'].map(async (n) => html(await page({ page: n }))))).join('');
      expect(new Set(all.match(/no[ -]\d+\./g)).size, what).toBe(120);
      expect(await html(await page({}))).toMatch(/Page 1 of 3/);
    }
    expect(await html(await Home())).toMatch(/and \d+ more/);
  });

  it('knows an invited person whatever the case of their address', async () => {
    const { app, ctx, repos } = await load();
    const invites = await import('../templates/portal/app/lib/invites');
    const { issueCsrfToken } = await import('pledgestack/kit');
    jar.__pledge_csrf = issueCsrfToken().token;
    const send = async (email: string) => {
      const context = { ...ctx, ip: '203.0.113.9', origin: 'http://localhost:3000' };
      const guard = (await invites.sendInvite.issueGuard({ csrfToken: jar.__pledge_csrf, userId: ctx.user.id, ip: context.ip })).token;
      await new Promise((r) => setTimeout(r, 900)); // the preset's minimum fill time
      expect(await invites.sendInvite.handleRequest(await post('/api/invites', { _guard: guard, email, role: 'member' }), context)).toMatchObject({ ok: true });
      return /token=([A-Za-z0-9_-]{43})/.exec(app.inbox.messages.at(-1)!.text)![1];
    };
    const first = await send('Sam@Example.com');
    const second = await send('sam@example.COM');
    expect((await repos.invites.list(ctx.tenant, {})).rows.map((i) => i.email)).toEqual(['sam@example.com']);
    expect((await invites.findInvite(first)).status).not.toBe('valid');
    expect((await invites.findInvite(second)).status).toBe('valid');
  });

  it('keeps the development inbox and the email previews out of every other place', async () => {
    await load();
    const { GET: inbox } = await import('../templates/portal/app/dev-inbox/route');
    const { GET: previews } = await import('../templates/admin/app/dev/emails/route');
    const open = async () => [(await inbox()).status, (await previews(new Request('http://localhost/dev/emails'))).status];
    expect(await open()).toEqual([200, 200]);
    vi.stubEnv('NODE_ENV', 'staging');
    expect(await open()).toEqual([404, 404]);
  });
});

describe('what production starts with', () => {
  it.each(['production', 'staging'])('has no sample rows and nobody signed in (%s)', async (env) => {
    const rows = async (db: { query(q: never): Promise<unknown[]> }, table: string) => {
      const { acrossTenants, sql } = await import('pledgestack/kit');
      return (await db.query(acrossTenants('no tenant may have a row', sql`SELECT * FROM ${sql.identifier(table)}`) as never)).length;
    };
    for (const [template, tables] of [['dashboard', ['orders']], ['ecommerce', ['products', 'orders']], ['portal', ['projects', 'project_files', 'invites']], ['admin', ['members', 'tenants', 'settings']]] as const) {
      vi.stubEnv('NODE_ENV', env);
      start(template);
      jar.demo_role = 'admin';
      const app = await import(`../templates/${template}/app/lib/app.ts`) as { getDb(): Promise<never>; currentUser?(): Promise<unknown>; requireContext(): Promise<{ user: { role: string } }>; queue?(): { list(q: object): Promise<unknown[]> } };
      for (const table of tables) expect(await rows(await app.getDb(), table), `${template} ${table}`).toBe(0);
      if (app.currentUser) expect(await app.currentUser(), template).toBeNull();
      else expect((await app.requireContext()).user.role, template).toBe('customer');
      if (app.queue) expect(await app.queue().list({}), template).toEqual([]);
    }
  });

  it('tells staff of an empty shop what to do', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    start('ecommerce');
    const { default: Catalog } = await import('../templates/ecommerce/app/page');
    expect(await html(await Catalog({ searchParams: {} }))).toContain('nothing for sale yet');
  });

  it('allows the demo by name, never "anything but production"', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const loose = files(TEMPLATES).filter((f) => /NODE_ENV\s*[!=]==?\s*['"]production/.test(readFileSync(f, 'utf8')));
    expect(loose).toEqual([]);
  });
});

describe('the database on disk', () => {
  it.each([['dashboard', '../templates/dashboard/app/lib/app'], ['ecommerce', '../templates/ecommerce/app/lib/app'], ['portal', '../templates/portal/app/lib/app'], ['admin', '../templates/admin/app/lib/app']])('%s: opens it again after a failure, not only after a restart', async (template, module) => {
    start(template);
    const folder = mkdtempSync(join(tmpdir(), 'pledge-db-'));
    try {
      // A file where the folder should be: the first request cannot open the database.
      writeFileSync(join(folder, 'data'), '');
      vi.stubEnv('SQLITE_PATH', join(folder, 'data', 'app.db'));
      const { getDb } = await import(module) as { getDb(): Promise<{ close?(): Promise<void> }> };
      await expect(getDb()).rejects.toThrow();
      rmSync(join(folder, 'data'));
      const db = await getDb();
      expect(await getDb()).toBe(db);
      await db.close?.();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('starters with a database may write in data/ and nowhere else; the others nowhere', async () => {
    for (const template of readdirSync(TEMPLATES).filter((t) => !t.startsWith('.'))) {
      const config = readFileSync(join(TEMPLATES, template, 'pledge.config.ts'), 'utf8');
      const grants = /^ {2}capabilities: \{ defaultApp: \[(.*)\] \},$/m.exec(config)?.[1];
      expect(grants, template).toBe(['admin', 'dashboard', 'ecommerce', 'portal'].includes(template) ? "'db', 'env', 'fs:write:./data'" : "'db', 'env'");
    }
  });

  it('portal: keeps uploads in data/uploads on the server, and in memory in development', async () => {
    for (const [mode, dir, where] of [['production', '', 'data/uploads'], ['production', 'data/files', 'data/files'], ['development', '', null]] as const) {
      start('portal');
      vi.stubEnv('NODE_ENV', mode);
      vi.stubEnv('UPLOAD_DIR', dir);
      const { storage } = await import('../templates/portal/app/lib/app') as { storage: { pathFor?(key: string): string } };
      expect(storage.pathFor?.('a.png') ?? null).toBe(where && join(process.cwd(), where, 'a.png'));
    }
  });
});

describe('migrations', () => {
  it('make the tables the schemas describe', async () => {
    const tables = new Map<string, string>();
    /** `CREATE TABLE` as a sorted list of columns. */
    const columns = (create: string) => create.slice(create.indexOf('(') + 1, create.lastIndexOf(')')).split(',').map((c) => c.trim().replace(/\s+/g, ' ')).sort();
    for (const template of ['dashboard', 'ecommerce', 'portal', 'admin']) {
      const dir = join(TEMPLATES, template, 'migrations');
      for (const file of readdirSync(dir)) {
        const text = readFileSync(join(dir, file), 'utf8').replace(/^--.*$/gm, '');
        for (const [create, name] of text.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \([\s\S]*?\n\)/g)) tables.set(`${template}.${name}`, create);
      }
      const schemas = await import(`../templates/${template}/app/lib/schema.ts`) as Record<string, { name?: string; options?: { tenantColumn?: string }; createTableSql?(d: 'postgres'): string }>;
      for (const schema of Object.values(schemas)) {
        // Schemas without a tenant only describe a form.
        if (!schema.createTableSql || !schema.options?.tenantColumn) continue;
        const key = `${template}.${schema.name}`;
        expect(tables.get(key), key).toBeDefined();
        expect(columns(tables.get(key)!), key).toEqual(columns(schema.createTableSql('postgres')));
        tables.delete(key);
      }
    }
    expect([...tables.keys()]).toEqual([]);
  });
});
