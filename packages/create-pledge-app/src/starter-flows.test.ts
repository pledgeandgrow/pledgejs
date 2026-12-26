import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { issueCsrfToken, stripeSignatureHeader } from 'pledgestack/kit';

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

/** Migrations are read from the folder the app runs in. */
function inStarter(template: string) {
  const before = process.cwd();
  beforeAll(() => process.chdir(fileURLToPath(new URL(`../templates/${template}`, import.meta.url))));
  afterAll(() => process.chdir(before));
}

function post(url: string, fields: Record<string, string | Blob>, csrf: string, cookie = csrf): Request {
  const body = new FormData();
  body.set('_csrf', csrf);
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request(`http://localhost${url}`, { method: 'POST', body, headers: { cookie: `__pledge_csrf=${cookie}`, accept: 'application/json', 'x-pledge-form': '1' } });
}

describe('e-commerce starter (ROADMAP goal 84)', () => {
  inStarter('ecommerce');
  it('prices the cart on the server, creates a pending order and marks it paid from a signed webhook once', async () => {
    const { token } = issueCsrfToken();
    jar.__pledge_csrf = token;
    const cartRoute = await import('../templates/ecommerce/app/api/cart/route');
    const checkoutRoute = await import('../templates/ecommerce/app/api/checkout/route');
    const webhookRoute = await import('../templates/ecommerce/app/api/webhooks/payments/route');
    const { orders, STORE } = await import('../templates/ecommerce/app/lib/app');

    // A tampered cart cookie cannot set prices; a product that does not exist is never sold.
    expect((await cartRoute.POST(post('/api/cart', { slug: 'coffee-maker', quantity: '2' }, token))).status).toBe(200);
    jar.cart += ',ghost:5,coffee-maker:abc';
    expect((await cartRoute.POST(post('/api/cart', { slug: 'desk-lamp', quantity: '1' }, 'f'.repeat(64), token))).status).toBe(403);
    expect((await cartRoute.POST(post('/api/cart', { slug: 'ghost', quantity: '1' }, token))).status).toBe(404);

    // The first try only says that the cart is not what it was; the cart then holds what can be bought.
    expect((await checkoutRoute.POST(post('/api/checkout', { email: 'buyer@example.com' }, token))).status).toBe(409);
    const res = await checkoutRoute.POST(post('/api/checkout', { email: 'buyer@example.com' }, token));
    expect(res.status).toBe(303);
    const { rows } = await (await orders()).list(STORE, {});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'pending' });
    expect(rows[0].total.toDecimal()).toBe('159.98');

    vi.stubEnv('PAYMENTS_WEBHOOK_SECRET', 'whsec_test_only_0123456789abcdef');
    const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', data: { object: { object: 'checkout.session', client_reference_id: rows[0].id, payment_status: 'paid', payment_intent: 'pi_1', amount_total: 15998, currency: 'usd' } } });
    const signed = () => new Request('http://localhost/api/webhooks/payments', {
      method: 'POST', body, headers: { 'stripe-signature': stripeSignatureHeader(body, 'whsec_test_only_0123456789abcdef', Math.floor(Date.now() / 1000)) },
    });
    expect((await webhookRoute.POST(signed())).status).toBe(200);
    expect(await (await webhookRoute.POST(signed())).json()).toMatchObject({ duplicate: true });
    const forged = new Request('http://localhost/api/webhooks/payments', { method: 'POST', body, headers: { 'stripe-signature': 't=1,v1=00' } });
    expect((await webhookRoute.POST(forged)).status).toBeGreaterThanOrEqual(400);
    expect((await (await orders()).get(STORE, rows[0].id))?.status).toBe('paid');
  });
});

describe('shop starter: hosted checkout in test mode, orders and refunds (ROADMAP-2 goal 180)', () => {
  inStarter('ecommerce');
  it('pays on the hosted test page, confirms through the signed webhook, refunds as admin', async () => {
    vi.stubEnv('PAYMENTS_WEBHOOK_SECRET', 'whsec_test_only_0123456789abcdef');
    const { token } = issueCsrfToken();
    jar.__pledge_csrf = token;
    const cartRoute = await import('../templates/ecommerce/app/api/cart/route');
    const checkoutRoute = await import('../templates/ecommerce/app/api/checkout/route');
    const payRoute = await import('../templates/ecommerce/app/api/checkout/test/route');
    const refundRoute = await import('../templates/ecommerce/app/api/orders/refund/route');
    const { orders, STORE } = await import('../templates/ecommerce/app/lib/app');

    expect((await cartRoute.POST(post('/api/cart', { slug: 'desk-lamp', quantity: '3' }, token))).status).toBe(200);
    const res = await checkoutRoute.POST(post('/api/checkout', { email: 'shopper@example.com' }, token));
    const hosted = new URL(res.headers.get('location')!, 'http://localhost');
    expect(hosted.pathname).toBe('/checkout/test');
    const session = hosted.searchParams.get('session')!;
    const orderId = jar.orders.split(',')[0];
    expect((await (await orders()).get(STORE, orderId))?.status).toBe('pending');

    // Customers cannot refund; the test page's Pay button confirms through the signed webhook.
    expect((await refundRoute.POST(post('/api/orders/refund', { id: orderId }, token))).status).toBe(403);
    const paid = await payRoute.POST(post('/api/checkout/test', { session, outcome: 'paid' }, token));
    expect(paid.headers.get('location')).toBe(`/orders/${orderId}`);
    expect((await (await orders()).get(STORE, orderId))?.status).toBe('paid');
    expect((await payRoute.POST(post('/api/checkout/test', { session, outcome: 'paid' }, token))).status).toBe(409);

    jar.demo_role = 'admin';
    expect((await refundRoute.POST(post('/api/orders/refund', { id: orderId }, token))).status).toBe(200);
    expect((await (await orders()).get(STORE, orderId))?.status).toBe('refunded');
    expect((await refundRoute.POST(post('/api/orders/refund', { id: orderId }, token))).status).toBe(409);
  });
});

describe('client portal starter (ROADMAP goal 85)', () => {
  inStarter('portal');
  it('isolates tenants, sniffs uploads and serves files only via signed URLs', async () => {
    const { token } = issueCsrfToken();
    jar.__pledge_csrf = token;
    const uploadRoute = await import('../templates/portal/app/api/projects/[id]/files/route');
    const fileRoute = await import('../templates/portal/app/files/[...key]/route');
    const invites = await import('../templates/portal/app/api/invites/route');
    const { sendInvite } = await import('../templates/portal/app/lib/invites');
    const { repos, inbox, requireContext, downloadSecret } = await import('../templates/portal/app/lib/app');
    const { signDownloadUrl } = await import('pledgestack/kit');

    const acme = await requireContext();
    const { projects, files } = await repos();
    const [project] = (await projects.list(acme.tenant, { sort: 'name' })).rows;
    jar.demo_tenant = 'globex';
    const globex = await requireContext();
    expect(await projects.get(globex.tenant, project.id)).toBeNull();
    // Another tenant cannot upload into acme's project.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const upload = (name: string, bytes: Uint8Array, type: string) =>
      uploadRoute.POST(post(`/api/projects/${project.id}/files`, { file: new File([bytes], name, { type }) }, token));
    expect((await upload('a.png', png, 'image/png')).status).toBe(404);
    delete jar.demo_tenant;

    expect((await upload('evil.png', new TextEncoder().encode('<script>alert(1)</script>'), 'image/png')).status).toBe(422);
    expect((await upload('logo.png', png, 'image/png')).status).toBe(303);
    const [stored] = (await files.list(acme.tenant, { filters: { project_id: project.id } })).rows;
    expect(stored.name).toBe('logo.png');
    expect(stored.storage_key).toMatch(/^t[0-9a-f]{40}\/[a-z0-9]+\.png$/);

    const url = signDownloadUrl(stored.storage_key, { secret: downloadSecret(), expiresInSeconds: 60, tenant: acme.tenant });
    const ok = await fileRoute.GET(new Request(`http://localhost${url}`));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await fileRoute.GET(new Request(`http://localhost/files/${stored.storage_key}`))).status).toBe(403);

    // Invites: a hardened form. Member role cannot invite; admin can, and the mail lands in the dev inbox.
    const guardFor = async (userId: string) => (await sendInvite.issueGuard({ csrfToken: token, userId, ip: '203.0.113.9' })).token;
    const [asMember, asAdmin] = [await guardFor('acme-member'), await guardFor('acme-client_admin')];
    await new Promise((r) => setTimeout(r, 900)); // the default preset's minimum fill time
    const invite = (guard: string, extra: Record<string, string> = {}) =>
      invites.POST(post('/api/invites', { _guard: guard, email: 'new@example.com', role: 'member', ...extra }, token));
    expect((await invites.POST(post('/api/invites', { email: 'new@example.com', role: 'member' }, token))).status).toBe(403);
    jar.demo_role = 'member';
    expect((await invite(asMember)).status).toBe(403);
    delete jar.demo_role;
    expect((await invite(asAdmin)).status).toBe(200);
    expect(inbox.messages.at(-1)).toMatchObject({ to: ['new@example.com'] });
    // The token was used; a replay is refused, and so is a field the form does not have.
    expect((await invite(asAdmin)).status).toBe(403);
    expect((await invite(await guardFor('acme-client_admin'), { tenant_id: 'globex' })).status).toBe(403);

    // The emailed link carries a random token; only its hash is stored. Accepting works once.
    const { findInvite, hashInviteToken } = await import('../templates/portal/app/lib/invites');
    const accept = await import('../templates/portal/app/api/invites/accept/route');
    const link = /\/accept-invite\?token=([A-Za-z0-9_-]{43})$/m.exec(inbox.messages.at(-1)!.text);
    expect(link).not.toBeNull();
    const inviteToken = link![1];
    const [storedInvite] = (await (await repos()).invites.list(acme.tenant, { pageSize: 10 })).rows;
    expect(storedInvite.token_hash).toBe(hashInviteToken(inviteToken));
    expect(JSON.stringify(storedInvite)).not.toContain(inviteToken);
    expect((await findInvite(inviteToken)).status).toBe('valid');
    expect((await findInvite('x'.repeat(43))).status).toBe('invalid');
    // Without the CSRF token the POST is refused and the invite stays unused.
    const noCsrf = await accept.POST(post('/api/invites/accept', { token: inviteToken }, 'wrong', token));
    expect(noCsrf.status).toBe(403);
    const accepted = await accept.POST(post('/api/invites/accept', { token: inviteToken }, token));
    expect(accepted.status).toBe(303);
    expect(accepted.headers.get('location')).toBe('/accept-invite?accepted=1');
    expect((await findInvite(inviteToken)).status).toBe('used');
    const again = await accept.POST(post('/api/invites/accept', { token: inviteToken }, token));
    expect(again.headers.get('location')).toBe(`/accept-invite?token=${inviteToken}`);
  });
});
