#!/usr/bin/env node
/**
 * Admin starter end to end (ROADMAP-2 goals 168, 169, 171, 172, 178).
 *
 * Scaffolds `templates/admin` from the workspace, builds it with pledgepack
 * (`security: 'strict'`), checks the chart island's JS budget, starts it and
 * drives a real browser through every screen: overview (chart island +
 * axe), users (role change), roles, tenants (create), audit log (the role
 * change is there with its diff), settings (save + feature flag), jobs
 * (retries the dead-lettered export), the notification bell (mark read) and
 * the email previews.
 *
 *   PLEDGEPACK_BINARY=… node scripts/admin-e2e.mjs [--keep]
 *
 * The starter's demo session is compiled out of production builds (it signs
 * everyone in as the demo admin), so the screens run under `pledge dev`; the
 * production build above proves the strict build and the island budget.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { axe, buildStarter, cleanup, E2eFailure, fail, launchBrowser, requireBuiltWorkspace, scaffoldStarter, withServer } from './starter-fixture.mjs';

const keep = process.argv.includes('--keep');
const PORT = Number(process.env.ADMIN_E2E_PORT ?? 4188);
/** Brotli budget for the overview route's client JS (React + the chart island). */
const ISLAND_BUDGET_KB = 100;

let dir;
let exitCode = 1;
let browser;
try {
  requireBuiltWorkspace();
  dir = await scaffoldStarter('admin');

  console.log('\nadmin-e2e: pledge build (security: strict)');
  const config = readFileSync(join(dir, 'pledge.config.ts'), 'utf8');
  if (!/security: 'strict'/.test(config)) fail('the admin starter must build in strict mode');
  const log = buildStarter(dir);

  // Chart island budget: "/" ships only React + the island; every other screen ships no JS.
  const routeLine = (route) => log.split('\n').find((l) => new RegExp(`^\\s*✓ ${route.replace(/\//g, '\\/')}\\s+[\\d.]+ kB`).test(l));
  const overview = routeLine('/');
  if (!overview) fail('no client JS line for / in the build output');
  const kb = Number(/([\d.]+) kB/.exec(overview)[1]);
  console.log(`  chart island route: ${kb} kB brotli (budget ${ISLAND_BUDGET_KB} kB)`);
  if (kb > ISLAND_BUDGET_KB) fail(`/ ships ${kb} kB, over the ${ISLAND_BUDGET_KB} kB budget`);
  for (const route of ['/users', '/roles', '/tenants', '/audit', '/settings', '/jobs']) {
    const line = routeLine(route);
    if (!line || !/\s0\.0 kB/.test(line)) fail(`${route} should ship no client JS: ${line ?? 'missing'}`);
  }
  if (!/all routes within their JS budget/.test(log)) fail('a route is over its JS budget');

  await withServer(dir, PORT, {}, async (base) => {
    browser = await launchBrowser();
    const context = await browser.newContext();
    const page = await context.newPage();
    const problems = [];
    page.on('console', (m) => {
      // Failed loads the page can see are reported with their URL by the response handler; the
      // browser's own favicon probe (invisible to page events) is the only other source.
      if (m.type() === 'error' && !/^Failed to load resource: .* 404/.test(m.text())) problems.push(`console: ${m.text()}`);
    });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
    const visit = async (path, heading) => {
      const res = await page.goto(`${base}${path}`);
      if (!res || res.status() !== 200) fail(`GET ${path} → ${res?.status()}`);
      const h1 = (await page.locator('main h1, body > h1').first().textContent())?.trim();
      if (h1 !== heading) fail(`${path}: expected heading "${heading}", got "${h1}"`);
      console.log(`  ✓ ${path} — ${heading}`);
    };

    // Overview: server-rendered chart, then the island hydrates (a read-out appears), axe passes.
    await visit('/', 'Overview');
    const figure = page.locator('figure').first();
    if (!(await figure.locator('svg[role="img"]').count())) fail('the chart SVG is not server-rendered');
    // The read-out needs the island; the bars and the table do not.
    await figure.locator('rect').first().hover();
    await figure.getByText('Members, admin: 1').waitFor({ timeout: 10_000 });
    const chartViolations = await axe(page, 'figure');
    if (chartViolations.length) fail(`axe (chart): ${JSON.stringify(chartViolations, null, 2)}`);
    const pageViolations = await axe(page);
    if (pageViolations.length) fail(`axe (overview page): ${JSON.stringify(pageViolations, null, 2)}`);
    console.log('  ✓ chart island hydrated; axe: 0 violations (chart and page)');

    // Users: change Alan's role (no JS: a plain form post).
    await visit('/users', 'Users');
    await page.getByLabel('Role of Alan Turing').selectOption('manager');
    await page.locator('tr[data-user="u-alan"] button[type="submit"]').click();
    await page.waitForURL(`${base}/users`);
    if ((await page.getByLabel('Role of Alan Turing').inputValue()) !== 'manager') fail('role change did not persist');
    console.log('  ✓ role change saved');

    await visit('/roles', 'Roles');
    if (!(await page.getByRole('row', { name: /settings\.manage/ }).textContent())?.includes('Yes')) fail('roles matrix is missing settings.manage');

    // Tenants and jobs belong to the platform: the admin of a customer has no link to them, and cannot open them.
    await visit('/', 'Overview');
    for (const path of ['/tenants', '/jobs']) {
      if (await page.locator(`a[href="${path}"]`).count()) fail(`the admin of a customer has a link to ${path}`);
      const { status } = await fetch(new URL(path, base), { headers: { cookie: 'demo_role=admin' } });
      if (status !== 403) fail(`the admin of a customer gets ${status} from ${path}, expected 403`);
    }
    console.log('  ✓ no tenants and no jobs for the admin of a customer');
    const demo = async (role) => {
      await page.getByLabel('Demo role').selectOption(role);
      await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Switch' }).click()]);
    };

    await visit('/audit', 'Audit log');
    const roleRow = page.locator('tr[data-action="users.role"]').first();
    const roleText = await roleRow.textContent();
    if (!roleText?.includes('users/u-alan') || !roleText.includes('role: viewer → manager') || !roleText.includes('u-ada')) fail(`audit log misses the role change: ${roleText}`);
    console.log('  ✓ audit log shows the role change diff');

    await visit('/settings', 'Settings');
    await page.getByLabel('Support email').fill('help@acme.example');
    await page.getByLabel('reports.export').check();
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.waitForURL(`${base}/settings?saved=1`);
    if ((await page.getByLabel('Support email').inputValue()) !== 'help@acme.example') fail('settings did not persist');
    if (!(await page.getByLabel('reports.export').isChecked())) fail('feature flag did not persist');
    console.log('  ✓ settings and a tenant feature flag saved');

    // From here on as the person who runs the platform.
    await demo('operator');
    await visit('/tenants', 'Tenants');
    await page.getByLabel('Name').fill('Initech');
    await page.getByLabel('Plan').selectOption('enterprise');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await page.waitForURL(`${base}/tenants`);
    if (!(await page.getByRole('cell', { name: 'Initech' }).count())) fail('new tenant is not listed');
    console.log('  ✓ tenant created');

    await visit('/audit', 'Audit log');
    if (!(await page.locator('tr[data-action="tenants.create"]').count())) fail('audit log misses the tenant creation');
    if (await page.locator('tr[data-action="users.role"]').count()) fail('the operator sees the audit log of a customer');
    console.log('  ✓ the new tenant is in the audit log of the operator, and nothing of a customer is');

    // Jobs: the seeded export is a dead letter; Retry requeues and runs it.
    await visit('/jobs', 'Jobs');
    const retry = page.getByRole('button', { name: /Retry job reports\.export job-q3-export/ });
    if (!(await retry.count())) fail('the failed export is not in the dead letters');
    await retry.click();
    await page.waitForURL(/\/jobs\?retried=job-q3-export/);
    if (await page.getByRole('button', { name: /Retry job reports\.export job-q3-export/ }).count()) fail('the job is still dead-lettered after retry');
    const counts = await page.locator('main').textContent();
    if (!/Job job-q3-export was queued again/.test(counts ?? '')) fail('no confirmation after retry');
    console.log('  ✓ failed job retried from the dashboard and completed');

    // Notification bell: unread items, mark all read.
    const bell = page.locator('details.pledge-bell');
    const label = await bell.locator('summary').getAttribute('aria-label');
    if (!/Notifications, [1-9]\d* unread/.test(label ?? '')) fail(`bell should show unread notifications: ${label}`);
    await bell.locator('summary').click();
    if (!(await bell.getByText('Report export failed').count())) fail('the failed-export notification is missing');
    await bell.getByRole('button', { name: /all read/i }).click();
    await page.waitForLoadState();
    if ((await page.locator('details.pledge-bell summary').getAttribute('aria-label')) !== 'Notifications, none unread') fail('mark all read did not clear the bell');
    console.log('  ✓ notifications delivered and marked read');

    if (problems.length) fail(`browser problems:\n${problems.join('\n')}`);

    // Email previews: every template with its sample data. The preview page's own CSP
    // (default-src 'none') refuses the dev server's injected HMR scripts, by design.
    const res = await page.goto(`${base}/dev/emails`);
    if (res?.status() !== 200) fail(`/dev/emails → ${res?.status()}`);
    const list = await page.locator('body').textContent();
    for (const name of ['invite', 'notification']) if (!list?.includes(name)) fail(`email preview misses ${name}`);
    await page.getByRole('link', { name: 'invite' }).click();
    if (!(await page.locator('iframe[sandbox=""]').count())) fail('email preview is not sandboxed');
    console.log('  ✓ email previews');
  }, { command: 'dev' });
  console.log('\nadmin-e2e: ok');
  exitCode = 0;
} catch (e) {
  console.error(`admin-e2e: ${e instanceof E2eFailure ? e.message : e?.stack ?? e}`);
} finally {
  await browser?.close().catch(() => {});
  cleanup(dir, keep);
}
process.exit(exitCode);
