/**
 * Two customers in every starter (ROADMAP-5 goal 531). Someone signed in to one
 * tenant, with every role that tenant has to give, asks each page and each API
 * route for the rows of another. The list of files is read from the disk: a
 * page or route that is added has to say here what it answers.
 */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from 'pledgestack/kit';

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
beforeEach(() => { vi.stubEnv('PAYMENTS_WEBHOOK_SECRET', 'whsec_test_only_0123456789abcdef'); });
afterEach(() => { for (const k of Object.keys(jar)) delete jar[k]; vi.unstubAllEnvs(); });
afterAll(() => process.chdir(repository));

/** A word in every text that belongs to the other customer. */
const SECRET = 'Zephyrine';

type Answer = { status: number; text: string };
/** `refused`: 404 or 403. `nothing`: takes no id of a row, or answers a public visitor; it may show nothing of the other customer. */
type Expected = 'refused' | 'nothing';
type Case = { asks: () => Promise<Answer>; is: Expected };

async function form(path: string, fields: Record<string, string | File>): Promise<Request> {
  const { issueCsrfToken } = await import('pledgestack/kit');
  const csrf = (jar.__pledge_csrf ??= issueCsrfToken().token);
  const body = new FormData();
  for (const [k, v] of Object.entries({ _csrf: csrf, ...fields })) body.set(k, v);
  return new Request(`http://localhost${path}`, { method: 'POST', body, headers: { cookie: `__pledge_csrf=${csrf}`, accept: 'application/json', 'x-pledge-form': '1' } });
}

function starter(template: string) {
  const app = join(TEMPLATES, template, 'app');
  process.chdir(join(TEMPLATES, template));
  vi.resetModules();
  const g = globalThis as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(g)) if (/^__pledge(Shop|Portal|Dashboard|TestCheckout)/.test(String(key)) || key === Symbol.for('pledge.admin-starter')) delete g[key];
  const load = (file: string) => import(/* @vite-ignore */ join(app, file)) as Promise<Record<string, unknown>>;
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

  return {
    load,
    files: files(app).map((f) => relative(app, f).replaceAll('\\', '/')).filter((f) => /(^|\/)(page|route|layout)\.tsx?$/.test(f)).sort(),
    /** Renders a page as the server does; an HttpError is its status. */
    page: (file: string, params: Record<string, string> = {}, search: Record<string, string> = {}) => async (): Promise<Answer> => {
      const mod = await load(file);
      const input = mod.input as { searchParams?: { parse(q: URLSearchParams): unknown } } | undefined;
      const searchParams = input?.searchParams ? input.searchParams.parse(new URLSearchParams(search)) : search;
      const { createElement } = await fromCli('react') as { createElement(c: unknown, p: unknown): never };
      const { prerenderToNodeStream } = await fromCli('react-dom/static') as { prerenderToNodeStream(e: unknown, o: object): Promise<{ prelude: AsyncIterable<Uint8Array> }> };
      let failed: { status?: number } | undefined;
      try {
        const { prelude } = await prerenderToNodeStream(createElement(mod.default, { params, searchParams, children: null }), { onError: (e: unknown) => { failed ??= e as { status?: number }; } });
        let text = '';
        for await (const chunk of prelude) text += Buffer.from(chunk).toString('utf8');
        if (!failed) return { status: 200, text };
      } catch (e) {
        failed ??= e as { status?: number };
      }
      if (!failed?.status) throw failed as Error;
      return { status: failed.status, text: String(failed) };
    },
    route: (file: string, request: () => Promise<Request> | Request) => async (): Promise<Answer> => {
      const req = await request();
      const handler = (await load(file))[req.method] as (r: Request) => Promise<Response>;
      const res = await handler(req);
      return { status: res.status, text: `${JSON.stringify([...res.headers])} ${await res.text()}` };
    },
  };
}
type Starter = ReturnType<typeof starter>;

const get = (path: string) => () => new Request(`http://localhost${path}`, { headers: { accept: 'application/json' } });

/** Everything the other customer has, to compare afterwards. */
async function rowsOf(db: Database, tables: readonly string[], tenant: string): Promise<string> {
  const { sql } = await import('pledgestack/kit');
  const rows = await Promise.all(tables.map((t) => db.query(sql`SELECT * FROM ${sql.identifier(t)} WHERE tenant_id = ${tenant}`)));
  return JSON.stringify(rows, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
}

/** Asks every case; `ids` may appear nowhere in an answer that lists things. */
async function askAll(s: Starter, cases: Record<string, Case | Case[]>, ids: readonly string[]) {
  // `file#2` is another request to the same file.
  expect([...new Set(Object.keys(cases))].sort(), 'every page, route and layout is asked').toEqual(s.files);
  for (const [file, list] of Object.entries(cases)) {
    for (const [i, c] of [list].flat().entries()) {
      const { status, text } = await c.asks();
      const what = `${file}${i ? ` (${i + 1})` : ''}`;
      if (c.is === 'refused') expect([403, 404], `${what} answered ${status}: ${text.slice(0, 300)}`).toContain(status);
      expect(text, what).not.toContain(SECRET);
      if (c.is === 'nothing') for (const id of ids) expect(text, `${what} names a row of the other customer`).not.toContain(id);
    }
  }
}

describe('two customers in every starter (ROADMAP-5 goal 531)', () => {
  it('dashboard', async () => {
    const s = starter('dashboard');
    const app = await s.load('lib/app.ts') as unknown as typeof import('../templates/dashboard/app/lib/app');
    const { Money, tenantScope } = await import('pledgestack/kit');
    const theirs = tenantScope('globex');
    const db = await app.getDb();
    const order = await app.orders(db).create(theirs, { customer: SECRET, email: `${SECRET}@example.com`, total: Money.of('987.65', 'USD'), status: 'paid', placed_on: new Date() });
    await app.auditLog.record({ actor: SECRET, action: 'orders.create', target: `orders/${order.id}`, tenant: 'globex', outcome: 'success' });
    const before = await rowsOf(db, ['orders'], 'globex');
    jar.demo_role = 'admin';

    await askAll(s, {
      'layout.tsx': { asks: s.page('layout.tsx'), is: 'nothing' },
      'page.tsx': { asks: s.page('page.tsx'), is: 'nothing' },
      'audit/page.tsx': { asks: s.page('audit/page.tsx'), is: 'nothing' },
      'orders/page.tsx': [{ asks: s.page('orders/page.tsx'), is: 'nothing' }, { asks: s.page('orders/page.tsx', {}, { status: 'paid', pageSize: '100' }), is: 'nothing' }],
      'orders/new/page.tsx': { asks: s.page('orders/new/page.tsx'), is: 'nothing' },
      'orders/[id]/page.tsx': { asks: s.page('orders/[id]/page.tsx', { id: order.id }), is: 'refused' },
      'api/demo-session/route.ts': { asks: s.route('api/demo-session/route.ts', () => { vi.stubEnv('NODE_ENV', 'production'); return form('/api/demo-session', { role: 'admin', tenant: 'globex' }); }), is: 'refused' },
      'api/orders/refund/route.ts': { asks: () => { vi.stubEnv('NODE_ENV', 'test'); return s.route('api/orders/refund/route.ts', () => form('/api/orders/refund', { id: order.id }))(); }, is: 'refused' },
      'api/orders/route.ts': [
        { asks: s.route('api/orders/route.ts', get('/api/orders?pageSize=100')), is: 'nothing' },
        { asks: s.route('api/orders/route.ts', get('/api/orders?format=csv')), is: 'nothing' },
        // A tenant named in the form is not a field of it.
        { asks: s.route('api/orders/route.ts', () => form('/api/orders', { customer: 'Mine', email: 'a@example.com', total: '1.00', tenant_id: 'globex' })), is: 'nothing' },
      ],
    }, [order.id]);
    expect(await rowsOf(db, ['orders'], 'globex')).toBe(before);
  });

  it('admin', async () => {
    const s = starter('admin');
    const app = await s.load('lib/app.ts') as unknown as typeof import('../templates/admin/app/lib/app');
    const { sql, tenantScope } = await import('pledgestack/kit');
    const theirs = tenantScope('globex');
    const db = await app.getDb();
    await db.execute(sql`INSERT INTO members (tenant_id, id, name, email, role) VALUES ('globex', 'u-other', ${SECRET}, 'z@globex.example', 'viewer')`);
    const settings = await (await app.settings()).create(theirs, { org_name: SECRET, support_email: `${SECRET}@example.com`, require_mfa: true });
    await app.auditLog.record({ actor: 'u-other', action: 'users.role', target: `users/${SECRET}`, tenant: 'globex', outcome: 'success' });
    await app.notifications.notify({ tenant: theirs, to: ['u-mary', 'u-other'], type: 'x', title: SECRET });
    const note = (await app.notifications.inbox({ user: { id: 'u-mary' }, tenant: theirs })).items[0]!;
    const job = app.queue().job<object>('other', () => { throw new Error(SECRET); }, { attempts: 1 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const jobId = await job.enqueue({}, { tenant: theirs });
    await app.queue().tick();
    const before = await rowsOf(db, ['members', 'settings'], 'globex');
    jar.demo_role = 'admin';
    await app.flags.set('reports.export', { tenant: 'acme' }, true);

    const page = (file: string, is: Expected = 'nothing', search = {}) => ({ asks: s.page(file, {}, search), is });
    await askAll(s, {
      'layout.tsx': page('layout.tsx'),
      'page.tsx': page('page.tsx'),
      'audit/page.tsx': page('audit/page.tsx'),
      'roles/page.tsx': page('roles/page.tsx'),
      'settings/page.tsx': page('settings/page.tsx'),
      'users/page.tsx': [page('users/page.tsx'), page('users/page.tsx', 'nothing', { q: 'zeph' })],
      // The platform's own pages: for its operators, and for nobody's admin.
      'jobs/page.tsx': page('jobs/page.tsx', 'refused'),
      'tenants/page.tsx': page('tenants/page.tsx', 'refused'),
      'api/audit/export/route.ts': { asks: s.route('api/audit/export/route.ts', get('/api/audit/export?format=csv')), is: 'nothing' },
      'api/jobs/retry/route.ts': { asks: s.route('api/jobs/retry/route.ts', () => form('/api/jobs/retry', { id: jobId })), is: 'refused' },
      'api/notifications/read/route.ts': { asks: s.route('api/notifications/read/route.ts', () => form('/api/notifications/read', { id: note.id, all: '' })), is: 'refused' },
      'api/settings/route.ts': { asks: s.route('api/settings/route.ts', () => form('/api/settings', { id: settings.id, tenant_id: 'globex', org_name: 'Mine', support_email: 'a@example.com' })), is: 'nothing' },
      'api/tenants/route.ts': { asks: s.route('api/tenants/route.ts', () => form('/api/tenants', { name: 'Mine', plan: 'free' })), is: 'refused' },
      'api/users/role/route.ts': { asks: s.route('api/users/role/route.ts', () => form('/api/users/role', { id: 'u-other', role: 'admin' })), is: 'refused' },
      // Development only.
      'dev/emails/route.ts': { asks: s.route('dev/emails/route.ts', () => { vi.stubEnv('NODE_ENV', 'production'); return get('/dev/emails')(); }), is: 'refused' },
      'api/demo-session/route.ts': { asks: s.route('api/demo-session/route.ts', () => form('/api/demo-session', { role: 'operator' })), is: 'refused' },
    }, ['u-other', 'u-mary', settings.id, note.id, jobId]);
    vi.stubEnv('NODE_ENV', 'test');
    expect(await rowsOf(db, ['members', 'settings'], 'globex')).toBe(before);
    expect((await app.queue().backend.get(jobId))?.status).toBe('failed');
    expect((await app.notifications.inbox({ user: { id: 'u-mary' }, tenant: theirs })).unread).toBe(1);
  });

  it('portal', async () => {
    const s = starter('portal');
    const app = await s.load('lib/app.ts') as unknown as typeof import('../templates/portal/app/lib/app');
    const { signDownloadUrl, tenantScope } = await import('pledgestack/kit');
    const theirs = tenantScope('globex');
    const { projects, files, invites } = await app.repos();
    const project = await projects.create(theirs, { name: SECRET, status: 'active' });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const stored = await app.uploaderFor(theirs).accept({ bytes: png });
    const file = await files.create(theirs, { project_id: project.id, name: `${SECRET}.png`, storage_key: stored.key, size: 9, uploaded_at: new Date().toISOString(), uploaded_by: 'globex-staff' });
    const invite = await invites.create(theirs, { email: `${SECRET}@example.com`, role: 'member', token_hash: 'a'.repeat(64), expires_at: new Date(Date.now() + 1e9).toISOString() });
    const link = signDownloadUrl(stored.key, { secret: app.downloadSecret(), tenant: theirs });
    const before = await rowsOf(await app.getDb(), ['projects', 'project_files', 'invites'], 'globex');
    // Staff of acme hold every permission there is.
    jar.demo_tenant = 'acme';
    jar.demo_role = 'staff';

    await askAll(s, {
      'layout.tsx': { asks: s.page('layout.tsx'), is: 'nothing' },
      'page.tsx': { asks: s.page('page.tsx'), is: 'nothing' },
      'projects/page.tsx': { asks: s.page('projects/page.tsx'), is: 'nothing' },
      'projects/[id]/page.tsx': { asks: s.page('projects/[id]/page.tsx', { id: project.id }), is: 'refused' },
      'team/page.tsx': { asks: s.page('team/page.tsx'), is: 'nothing' },
      // Open to everyone who holds the secret of an invite; its id is not that secret.
      'accept-invite/page.tsx': { asks: s.page('accept-invite/page.tsx', {}, { token: 'a'.repeat(43) }), is: 'nothing' },
      'api/invites/accept/route.ts': { asks: s.route('api/invites/accept/route.ts', () => form('/api/invites/accept', { token: 'a'.repeat(43) })), is: 'nothing' },
      'api/files/delete/route.ts': { asks: s.route('api/files/delete/route.ts', () => form('/api/files/delete', { id: file.id })), is: 'refused' },
      'api/invites/revoke/route.ts': { asks: s.route('api/invites/revoke/route.ts', () => form('/api/invites/revoke', { id: invite.id })), is: 'refused' },
      'api/invites/route.ts': { asks: s.route('api/invites/route.ts', () => form('/api/invites', { email: 'a@example.com', tenant_id: 'globex' })), is: 'nothing' },
      'api/projects/route.ts': { asks: s.route('api/projects/route.ts', () => form('/api/projects', { name: 'Mine', tenant_id: 'globex' })), is: 'nothing' },
      'api/projects/[id]/route.ts': { asks: s.route('api/projects/[id]/route.ts', () => form(`/api/projects/${project.id}`, { id: project.id, status: 'done' })), is: 'refused' },
      'api/projects/[id]/files/route.ts': { asks: s.route('api/projects/[id]/files/route.ts', () => form(`/api/projects/${project.id}/files`, { file: new File([png], 'a.png', { type: 'image/png' }) })), is: 'refused' },
      // Even a working link of the other customer, passed on.
      'files/[...key]/route.ts': [{ asks: s.route('files/[...key]/route.ts', get(link)), is: 'refused' }, { asks: s.route('files/[...key]/route.ts', get(`/files/${stored.key}`)), is: 'refused' }],
      // Development only.
      'dev-inbox/route.ts': { asks: s.route('dev-inbox/route.ts', () => { vi.stubEnv('NODE_ENV', 'production'); return get('/dev-inbox')(); }), is: 'refused' },
      'api/demo-session/route.ts': { asks: s.route('api/demo-session/route.ts', () => form('/api/demo-session', { role: 'staff', tenant: 'globex' })), is: 'refused' },
    }, [project.id, file.id, invite.id, stored.key]);
    vi.stubEnv('NODE_ENV', 'test');
    expect(await rowsOf(await app.getDb(), ['projects', 'project_files', 'invites'], 'globex')).toBe(before);
    expect(await app.storage.get(stored.key)).not.toBeNull();
    // The link does work for whom it was made.
    jar.demo_tenant = 'globex';
    const mine = await s.route('files/[...key]/route.ts', get(link))();
    expect([mine.status, mine.text.includes(SECRET)]).toEqual([200, true]);
  });

  it('ecommerce', async () => {
    const s = starter('ecommerce');
    const app = await s.load('lib/app.ts') as unknown as typeof import('../templates/ecommerce/app/lib/app');
    const { Money, stripeSignatureHeader, tenantScope } = await import('pledgestack/kit');
    const theirs = tenantScope('other-shop');
    const product = await (await app.products()).create(theirs, { slug: 'zephyrine-lamp', name: SECRET, category: 'home', price: Money.of('5.00', 'USD'), stock: 7 });
    const order = await (await app.orders()).create(theirs, {
      email: `${SECRET}@example.com`, lines: JSON.stringify([{ slug: product.slug, name: SECRET, quantity: 1, unit: { amount: '5.00', currency: 'USD' } }]), total: Money.of('5.00', 'USD'),
      status: 'paid', payment_ref: 'pi_other', refunded: Money.zero('USD'), problem: SECRET, reserved_until: new Date(0).toISOString(), placed_at: new Date().toISOString(),
    });
    const db = await app.getDb();
    const before = await rowsOf(db, ['products', 'orders'], 'other-shop');
    jar.demo_role = 'admin';
    // A cookie is what the visitor says: the other shop's order and product are in it.
    jar.orders = order.id;
    jar.cart = `${product.slug}:1`;

    const page = (file: string, is: Expected = 'nothing', params = {}, search = {}) => ({ asks: s.page(file, params, search), is });
    const event = (type: string, object: object) => () => {
      const now = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({ id: `evt_${type}`, object: 'event', type, created: now, livemode: false, data: { object } });
      return new Request('http://localhost/api/webhooks/payments', { method: 'POST', body, headers: { 'content-type': 'application/json', 'stripe-signature': stripeSignatureHeader(body, process.env.PAYMENTS_WEBHOOK_SECRET!, now) } });
    };
    await askAll(s, {
      'layout.tsx': page('layout.tsx'),
      'page.tsx': [page('page.tsx'), page('page.tsx', 'nothing', {}, { q: 'zephyrin', category: 'home' })],
      'cart/page.tsx': page('cart/page.tsx'),
      'orders/page.tsx': page('orders/page.tsx'),
      'orders/[id]/page.tsx': page('orders/[id]/page.tsx', 'refused', { id: order.id }),
      'products/[slug]/page.tsx': page('products/[slug]/page.tsx', 'refused', { slug: product.slug }),
      'admin/orders/page.tsx': page('admin/orders/page.tsx'),
      'admin/products/page.tsx': page('admin/products/page.tsx'),
      'admin/products/new/page.tsx': page('admin/products/new/page.tsx'),
      'checkout/test/page.tsx': page('checkout/test/page.tsx', 'refused', {}, { session: order.id }),
      'api/cart/route.ts': { asks: s.route('api/cart/route.ts', () => form('/api/cart', { slug: product.slug, quantity: '1' })), is: 'refused' },
      // Takes a product out of the visitor's own cookie; it looks nothing up.
      'api/cart/update/route.ts': { asks: s.route('api/cart/update/route.ts', () => form('/api/cart/update', { slug: product.slug, quantity: '2' })), is: 'nothing' },
      'api/checkout/route.ts': { asks: async () => {
        const answer = await s.route('api/checkout/route.ts', () => form('/api/checkout', { email: 'a@example.com' }))();
        expect(answer.status).toBe(409); // "the stock has changed": there is no such product here
        return answer;
      }, is: 'nothing' },
      'api/checkout/test/route.ts': { asks: s.route('api/checkout/test/route.ts', () => { vi.stubEnv('NODE_ENV', 'production'); return form('/api/checkout/test', { session: order.id, outcome: 'paid' }); }), is: 'refused' },
      'api/demo-session/route.ts': { asks: s.route('api/demo-session/route.ts', () => form('/api/demo-session', { role: 'admin' })), is: 'refused' },
      'api/orders/refund/route.ts': { asks: () => { vi.stubEnv('NODE_ENV', 'test'); return s.route('api/orders/refund/route.ts', () => form('/api/orders/refund', { id: order.id }))(); }, is: 'refused' },
      'api/products/route.ts': { asks: s.route('api/products/route.ts', () => form('/api/products', { id: product.id, tenant_id: 'other-shop', name: 'Mine', category: 'home', price: '1.00', stock: '1' })), is: 'nothing' },
      'api/products/stock/route.ts': { asks: s.route('api/products/stock/route.ts', () => form('/api/products/stock', { id: product.id, was: '7', stock: '0' })), is: 'refused' },
      // Signed by the provider, but for an order that is not of this shop.
      'api/webhooks/payments/route.ts': [
        { asks: s.route('api/webhooks/payments/route.ts', event('charge.refunded', { id: 'ch', object: 'charge', amount: 500, amount_refunded: 500, refunded: true, currency: 'usd', payment_intent: 'pi_other', metadata: { order_id: order.id } })), is: 'nothing' },
        { asks: s.route('api/webhooks/payments/route.ts', event('checkout.session.expired', { id: 'cs', object: 'checkout.session', mode: 'payment', payment_status: 'unpaid', client_reference_id: order.id, currency: 'usd', metadata: {} })), is: 'nothing' },
      ],
    }, [order.id, product.id]);
    expect(await rowsOf(db, ['products', 'orders'], 'other-shop')).toBe(before);
  });
});
