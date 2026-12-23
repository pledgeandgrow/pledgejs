#!/usr/bin/env node
/**
 * Shop starter end to end in the payment provider's test mode (ROADMAP-2
 * goal 180): catalog → product → cart → checkout → the provider's hosted
 * page (test mode, local: no account, no keys, no network) → Pay → the
 * signed webhook marks the order paid → order page → an admin refunds it →
 * the refund webhook marks it refunded. A forged webhook is refused, and a
 * cancelled checkout leaves its order failed.
 *
 *   PLEDGEPACK_BINARY=… node scripts/shop-e2e.mjs [--keep]
 *
 * Runs under `pledge dev`: the starter's demo admin (for refunds) and the
 * test-mode provider are compiled out of production builds.
 */
import { randomBytes } from 'node:crypto';
import { cleanup, E2eFailure, fail, launchBrowser, requireBuiltWorkspace, scaffoldStarter, withServer } from './starter-fixture.mjs';

const keep = process.argv.includes('--keep');
const PORT = Number(process.env.SHOP_E2E_PORT ?? 4189);

let dir;
let browser;
let exitCode = 1;
try {
  requireBuiltWorkspace();
  dir = await scaffoldStarter('ecommerce');
  // A random test-mode webhook secret, generated for this run only.
  const env = { PAYMENTS_WEBHOOK_SECRET: `whsec_test_${randomBytes(16).toString('hex')}` };

  await withServer(dir, PORT, env, async (base) => {
    browser = await launchBrowser();
    const context = await browser.newContext();
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
    const status = async () => (await page.locator('[data-order-status]').getAttribute('data-order-status'));

    // Catalog → product → cart.
    await page.goto(`${base}/`);
    await page.getByRole('link', { name: /Coffee Maker/ }).click();
    await page.waitForURL(`${base}/products/coffee-maker`);
    await page.getByLabel('Quantity').fill('2');
    await page.getByRole('button', { name: 'Add to cart' }).click();
    await page.waitForURL(`${base}/cart`);
    if (!(await page.getByText('Total: $159.98').count())) fail('cart total should be $159.98 (2 × $79.99, priced on the server)');
    console.log('  ✓ catalog → product → cart ($159.98)');

    // Checkout → the provider's hosted page in test mode → Pay.
    await page.getByLabel('Email').fill('shopper@example.com');
    await page.getByRole('button', { name: 'Checkout' }).click();
    await page.waitForURL(/\/checkout\/test\?session=cs_test_/);
    if (!(await page.getByText('Test mode').count())) fail('hosted page is not in test mode');
    if (!(await page.getByText('$159.98').count())) fail('hosted page shows the wrong amount');
    await page.getByRole('button', { name: 'Pay' }).click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
    const orderUrl = page.url();
    const orderId = orderUrl.split('/').pop();
    if ((await status()) !== 'paid') fail(`order should be paid after the webhook, is ${await status()}`);
    console.log(`  ✓ hosted test checkout paid; webhook marked order ${orderId.slice(0, 8)} paid`);

    // A forged webhook is refused.
    const forged = await page.request.post(`${base}/api/webhooks/payments`, {
      data: JSON.stringify({ id: 'evt_forged', type: 'charge.refunded', data: { object: { object: 'charge', refunded: true, metadata: { order_id: orderId } } } }),
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` },
    });
    if (forged.status() < 400) fail(`forged webhook accepted (${forged.status()})`);
    await page.reload();
    if ((await status()) !== 'paid') fail('a forged webhook changed the order');
    console.log(`  ✓ forged webhook refused (${forged.status()})`);

    // Another browser cannot see the order.
    const stranger = await browser.newContext();
    const strangerPage = await stranger.newPage();
    // The 404 is thrown inside the starter's loading boundary, so the status is streamed as 200; the order must not render.
    await strangerPage.goto(orderUrl);
    if (await strangerPage.locator('[data-order-status]').count()) fail('another browser can see the order');
    await stranger.close();

    // A customer cannot refund; the demo admin can.
    const denied = await page.request.post(`${base}/api/orders/refund`, { form: { id: orderId }, headers: { accept: 'application/json' } });
    if (denied.status() !== 403) fail(`customer refund should be 403, got ${denied.status()}`);
    await context.addCookies([{ name: 'demo_role', value: 'admin', url: base }]);
    await page.goto(`${base}/admin/orders`);
    const row = page.locator(`tr[data-order="${orderId}"]`);
    if (!(await row.getByText('paid').count())) fail('admin orders list should show the paid order');
    await row.getByRole('button', { name: /Refund order/ }).click();
    await page.waitForURL(`${base}/admin/orders`);
    if (!(await page.locator(`tr[data-order="${orderId}"]`).getByText('refunded').count())) fail('order not refunded in the admin list');
    await page.goto(orderUrl);
    if ((await status()) !== 'refunded') fail(`order should be refunded, is ${await status()}`);
    console.log('  ✓ admin refund → provider → refund webhook → order refunded');

    // Staff add a product, and it is for sale.
    await page.goto(`${base}/admin/products`);
    await page.getByRole('link', { name: 'Add a product' }).click();
    await page.getByLabel('Name').fill('Oak Table');
    await page.getByLabel('Price (USD)').fill('89.5');
    await page.getByLabel('In stock').fill('4');
    await page.getByRole('button', { name: 'Add product' }).click();
    await page.waitForURL(`${base}/admin/products`);
    if (!(await page.getByText('Oak Table is now for sale.').count())) fail('no message after adding a product');
    await page.goto(`${base}/products/oak-table`);
    if (!(await page.getByText('$89.50').count())) fail('the new product is not in the shop');
    console.log('  ✓ staff added a product');

    // A cancelled checkout: the order fails, nothing is charged.
    await context.clearCookies({ name: 'demo_role' });
    await page.goto(`${base}/products/desk-lamp`);
    await page.getByRole('button', { name: 'Add to cart' }).click();
    await page.waitForURL(`${base}/cart`);
    await page.getByLabel('Email').fill('shopper@example.com');
    await page.getByRole('button', { name: 'Checkout' }).click();
    await page.waitForURL(/\/checkout\/test/);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForURL(/\/cart\?cancelled=1/);
    await context.addCookies([{ name: 'demo_role', value: 'admin', url: base }]);
    await page.goto(`${base}/admin/orders`);
    if (!(await page.getByRole('cell', { name: 'failed' }).count())) fail('cancelled checkout should leave a failed order');
    console.log('  ✓ cancelled checkout → order failed');

    if (problems.length) fail(`browser problems:\n${problems.join('\n')}`);
  }, { command: 'dev' });
  console.log('\nshop-e2e: ok');
  exitCode = 0;
} catch (e) {
  console.error(`shop-e2e: ${e instanceof E2eFailure ? e.message : e?.stack ?? e}`);
} finally {
  await browser?.close().catch(() => {});
  cleanup(dir, keep);
}
process.exit(exitCode);
