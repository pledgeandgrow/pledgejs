import { expect, test } from '@playwright/test';
import { ADA, csrfFrom, GRACE, login, SAM, stepUp, VIC } from './helpers';

/**
 * The security claims of the ops console, end to end in Chrome against
 * the production server: sign-in, role denial, the two-person refund
 * rule, PII masking with audited reveal, and the audit trail itself.
 * Tests share one seeded database and run in order.
 */

test.describe.configure({ mode: 'serial' });

test('login: wrong password is refused, right one opens a hardened session', async ({ page, context }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);

  await login(page, ADA, 'not-the-password');
  await expect(page).toHaveURL(/\/login\?error=login/);
  await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');

  // Unknown accounts get the same answer (no account enumeration).
  await login(page, 'nobody@ops.example', 'whatever-password');
  await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');

  await login(page, ADA);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('whoami')).toHaveText('Ada Admin (admin)');

  const session = (await context.cookies()).find((c) => c.name.includes('pledge_session'));
  expect(session, 'session cookie').toBeTruthy();
  expect(session!.httpOnly).toBe(true);
  expect(session!.sameSite).toBe('Strict');

  const res = await page.goto('/');
  const csp = res!.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("require-trusted-types-for 'script'");
  expect(csp).toContain("frame-ancestors 'none'");

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect((await page.goto('/customers'))!.url()).toMatch(/\/login$/);
});

const FIELD = 'password';

test('login: a forged form without the CSRF token is refused', async ({ request, baseURL }) => {
  const res = await request.post('/api/auth/login', {
    form: { email: ADA, [FIELD]: 'x' },
    headers: { origin: baseURL! },
    maxRedirects: 0,
  });
  expect([303, 403]).toContain(res.status());
  if (res.status() === 303) expect(res.headers().location).toMatch(/error=csrf/);
});

test('role denial: a viewer sees no actions, and the server refuses them anyway', async ({ page, baseURL }) => {
  await login(page, VIC);
  await expect(page.getByTestId('whoami')).toHaveText('Vic Viewer (viewer)');

  // No navigation to sections the role cannot read; direct visits are 403.
  await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
  expect((await page.goto('/audit'))!.status()).toBe(403);
  expect((await page.goto('/system'))!.status()).toBe(403);

  // No decision buttons in the refund queue.
  await page.goto('/refunds');
  await expect(page.locator('tr[data-refund="ref_seed_1"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  // A hand-crafted request with a valid session and CSRF token is still denied.
  const csrf = await csrfFrom(page);
  const res = await page.request.post('/api/refunds/decide', {
    form: { _csrf: csrf, id: 'ref_seed_1', decision: 'approve' },
    headers: { origin: baseURL!, accept: 'application/json' },
  });
  expect(res.status()).toBe(403);
  const flag = await page.request.post('/api/flags', {
    form: { _csrf: csrf, flag: 'customers.csv-export', enabled: 'on' },
    headers: { origin: baseURL!, accept: 'application/json' },
  });
  expect(flag.status()).toBe(403);

  // The viewer cannot reveal PII: no button, and the endpoint refuses.
  await page.goto('/customers/cus_002');
  await expect(page.getByRole('button', { name: 'Reveal personal data' })).toHaveCount(0);
  const reveal = await page.request.post('/api/customers/reveal', {
    form: { _csrf: csrf, id: 'cus_002' },
    headers: { origin: baseURL!, accept: 'application/json' },
  });
  expect(reveal.status()).toBe(403);
});

test('PII is masked until a support agent reveals it with a second factor', async ({ page }) => {
  await login(page, SAM);
  await page.goto('/customers');
  const table = page.locator('[data-pledge-datatable] table');
  await expect(table).toBeVisible();
  // The list never shows a full email or phone number.
  await expect(table).not.toContainText('@example.com');
  await expect(table).toContainText('•••');

  await page.goto('/customers/cus_002');
  const profile = page.getByTestId('profile');
  await expect(page.getByTestId('pii-state')).toHaveText('masked');
  const maskedEmail = await profile.locator('[data-field="email"]').innerText();
  expect(maskedEmail).toMatch(/^.•••@.•••\./);
  await expect(profile.locator('[data-field="phone"]')).toContainText('•');

  // Reveal → asks for the authenticator code → back on the customer.
  await page.getByRole('button', { name: 'Reveal personal data' }).click();
  await stepUp(page, SAM);
  await expect(page).toHaveURL(/\/customers\/cus_002$/);
  await page.getByRole('button', { name: 'Reveal personal data' }).click();
  await expect(page.getByTestId('pii-state')).toHaveText('revealed for 5 minutes');
  await expect(profile.locator('[data-field="email"]')).toHaveText(/^[a-z0-9.]+@example\.com$/);
  await expect(profile.locator('[data-field="phone"]')).toHaveText(/^\+1 202 555 01\d\d$/);

  // The grant is per customer: the next one is still masked.
  await page.goto('/customers/cus_003');
  await expect(page.getByTestId('pii-state')).toHaveText('masked');
});

test('refunds: the requester can never approve their own refund (two-person rule)', async ({ page, browser, baseURL }) => {
  // Ada (admin) requests a refund.
  await login(page, ADA);
  await page.goto('/orders/ord_1003');
  await page.getByLabel('Amount (USD)').fill('5.00');
  await page.getByLabel('Reason').fill('Late delivery goodwill credit');
  await page.getByRole('button', { name: 'Request refund' }).click();
  await expect(page).toHaveURL(/\/refunds\?requested=1/);
  const row = page.locator('tr', { hasText: 'Late delivery goodwill credit' });
  await expect(row).toContainText('Waiting for another approver');
  await expect(row.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const refundId = await row.getAttribute('data-refund');
  expect(refundId).toMatch(/^ref_/);

  // Even after a fresh second factor, a hand-crafted approval by Ada is refused.
  await page.goto('/step-up?next=/refunds');
  await page.getByLabel('Authenticator code').waitFor();
  await stepUp(page, ADA);
  const csrf = await csrfFrom(page);
  const self = await page.request.post('/api/refunds/decide', {
    form: { _csrf: csrf, id: refundId!, decision: 'approve' },
    headers: { origin: baseURL!, accept: 'application/json' },
  });
  expect(self.status()).toBe(403);
  expect(JSON.stringify(await self.json())).toContain('someone other than the person who requested it');

  // Over-refunding is refused too.
  await page.goto('/orders/ord_1003');
  const left = await page.getByTestId('refundable').innerText();
  await page.getByLabel('Amount (USD)').fill('99999.00');
  await page.getByLabel('Reason').fill('Trying to refund too much');
  await page.getByRole('button', { name: 'Request refund' }).click();
  await expect(page.getByRole('alert')).toHaveText('That is more than can still be refunded on this order.');
  await expect(page.getByTestId('refundable')).toHaveText(left);

  // Grace (another admin) approves it after her own step-up.
  const grace = await browser.newContext({ baseURL });
  const gp = await grace.newPage();
  await login(gp, GRACE);
  await gp.goto('/refunds');
  await gp.locator(`tr[data-refund="${refundId}"]`).getByRole('button', { name: 'Approve' }).click();
  await stepUp(gp, GRACE);
  await expect(gp).toHaveURL(/\/refunds$/);
  await gp.locator(`tr[data-refund="${refundId}"]`).getByRole('button', { name: 'Approve' }).click();
  await expect(gp).toHaveURL(/\/refunds\?decided=1/);
  await gp.goto('/refunds?status=approved');
  await expect(gp.locator(`tr[data-refund="${refundId}"]`)).toContainText('approved by Grace Approver');
  await grace.close();
});

test('audit: every sensitive step is recorded and the hash chain verifies', async ({ page }) => {
  await login(page, ADA);
  await page.goto('/audit');
  await expect(page.getByTestId('chain')).toHaveText(/Hash chain intact: \d+ events verified\./);

  const rows = (action: string, outcome?: string) =>
    page.locator(`tr[data-action="${action}"]${outcome ? `[data-outcome="${outcome}"]` : ''}`);
  await expect(rows('auth.login', 'denied').first()).toBeVisible();
  await expect(rows('auth.login', 'success').first()).toBeVisible();
  await expect(rows('auth.step-up', 'success').first()).toBeVisible();
  await expect(rows('customers.reveal', 'success').first()).toContainText('stf_sam');
  await expect(rows('customers.reveal', 'success').first()).toContainText('customers/cus_002');
  await expect(rows('refunds.request', 'success').first()).toContainText('stf_ada');
  // Ada's self-approval and the step-up prompts before approving are refusals on record.
  await expect(rows('refunds.decide', 'denied').filter({ hasText: 'stf_ada' }).first()).toBeVisible();
  await expect(rows('refunds.decide', 'success').first()).toContainText('stf_grace');
  await expect(rows('refunds.decide', 'success').first()).toContainText('status: pending → approved');
  // The viewer's refused attempts are on record as well.
  await expect(rows('refunds.decide', 'denied').filter({ hasText: 'stf_vic' })).toHaveCount(1);

  // Filtering works through validated query parameters.
  await page.goto('/audit?action=customers.&outcome=success');
  await expect(page.locator('tbody tr')).not.toHaveCount(0);
  for (const a of await page.locator('tbody tr').evaluateAll((trs) => trs.map((t) => t.getAttribute('data-action')))) {
    expect(a).toMatch(/^customers\./);
  }
});

test('operations: readiness and health are reported', async ({ page, request }) => {
  const ready = await request.get('/api/readyz');
  expect(ready.status()).toBe(200);
  expect(await ready.json()).toEqual({ status: 'ready' });
  expect((await request.get('/health')).status()).toBe(200);

  await login(page, ADA);
  await page.goto('/system');
  for (const check of ['database', 'migrations', 'audit chain']) {
    await expect(page.locator(`tr[data-check="${check}"]`)).toContainText('ok');
  }
});
