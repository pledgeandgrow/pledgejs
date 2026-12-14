#!/usr/bin/env node
/**
 * Opens every page of the built site (site/dist, via preview.mjs) in a real
 * browser and fails on: a console error (CSP violations included), an
 * uncaught page error, a failed or non-200 request, a page without its
 * stylesheet applied, or an axe-core WCAG 2.1 A/AA violation.
 *
 * Uses Playwright's Chromium, or an installed Chrome/Edge when that is
 * missing (scripts/starter-fixture.mjs launchBrowser).
 *
 *   node site/scripts/browser-check.mjs
 *   node site/scripts/browser-check.mjs --channel chrome   # the installed Chrome
 */
import { axe, launchBrowser } from '../../scripts/starter-fixture.mjs';
import { PAGES } from './gen-content.mjs';
import { startPreview } from './preview.mjs';

const PORT = Number(process.env.SITE_CHECK_PORT ?? 4323);
const base = `http://127.0.0.1:${PORT}`;
const server = await startPreview(PORT);
const channelAt = process.argv.indexOf('--channel');
const browser = channelAt > 0
  ? await (await import('@playwright/test')).chromium.launch({ channel: process.argv[channelAt + 1] })
  : await launchBrowser();
const problems = [];
try {
  const page = await browser.newPage();
  let route = '/';
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${route}: console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${route}: page error: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`${route}: request failed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() !== 200) problems.push(`${route}: ${r.status()} for ${r.url()}`); });
  for (route of ['/', ...PAGES.map((p) => p.route)]) {
    await page.goto(base + route, { waitUntil: 'load' });
    const styled = await page.evaluate(() => getComputedStyle(document.querySelector('.site-header')).borderBottomStyle === 'solid');
    if (!styled) problems.push(`${route}: site.css not applied`);
    const scripts = await page.evaluate(() => document.scripts.length);
    if (scripts) problems.push(`${route}: ${scripts} script element(s)`);
    for (const v of await axe(page)) problems.push(`${route}: axe ${v.id} (${v.impact}): ${v.help} — ${v.nodes.join(', ')}`);
    console.log(`  ✓ ${route}`);
  }
  // Navigation works without JavaScript: follow a sidebar link and a table-of-contents link.
  await page.goto(`${base}/tutorial`);
  await page.click('.sidebar a[href="/benchmarks"]');
  if (new URL(page.url()).pathname !== '/benchmarks') problems.push(`sidebar link led to ${page.url()}`);
  const first = await page.getAttribute('.toc a', 'href');
  await page.click('.toc a');
  if (new URL(page.url()).hash !== first) problems.push(`table of contents link led to ${page.url()}`);
} finally {
  await browser.close();
  server.close();
}
if (problems.length) {
  console.error(`✗ ${problems.length} problem(s) in the browser:`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`✓ ${PAGES.length + 1} pages load in ${channelAt > 0 ? process.argv[channelAt + 1] : browser.browserType().name()} ${browser.version()} with no console errors, no requests failing, no axe violations`);
