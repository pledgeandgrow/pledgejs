#!/usr/bin/env node
/**
 * Web vitals budget for the starters (ROADMAP-2 goal 195). Lighthouse CI is
 * not a dependency of this repo, so this measures the same three metrics
 * with the browser's own performance APIs through Playwright:
 *
 * - LCP: the last `largest-contentful-paint` entry before the first input;
 * - CLS: the largest session window of `layout-shift` entries without
 *   recent input (the web-vitals definition);
 * - INP (proxy): the longest Event Timing entry over a scripted set of
 *   interactions (click on content, keyboard focus moves), a lab stand-in
 *   for the field metric.
 *
 * Each route is loaded in a fresh context, with a 4× CPU slowdown on
 * Chromium (closer to a mid-range phone and steadier across machines), three
 * times; the median is compared with absolute budgets and with the stored
 * baseline (perf/web-vitals-baseline.json): a run fails when a metric is over
 * its budget or regressed beyond the allowed factor + slack.
 *
 *   node scripts/web-vitals.mjs                     # check
 *   node scripts/web-vitals.mjs --update-baseline   # record a new baseline (review it)
 *
 * Environment: WEB_VITALS_STARTER [default], WEB_VITALS_PORT [4205],
 * WEB_VITALS_RUNS [3]. Needs `pnpm build:packages` and PLEDGEPACK_BINARY.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStarter, cleanup, E2eFailure, launchBrowser, requireBuiltWorkspace, ROOT, scaffoldStarter, withServer } from './starter-fixture.mjs';

const BASELINE = join(ROOT, 'perf/web-vitals-baseline.json');
const STARTER = process.env.WEB_VITALS_STARTER ?? 'default';
const PORT = Number(process.env.WEB_VITALS_PORT ?? 4205);
const RUNS = Number(process.env.WEB_VITALS_RUNS ?? 3);
const ROUTES = { default: ['/', '/blog', '/features'] };

/** Installed before any page script: collects LCP, CLS and event timings. */
const OBSERVERS = `
(() => {
  const v = { lcp: 0, cls: 0, inp: 0, events: 0 };
  window.__vitals = v;
  let inputSeen = false;
  const observe = (type, cb, extra) => { try { new PerformanceObserver((l) => l.getEntries().forEach(cb)).observe({ type, buffered: true, ...extra }); } catch {} };
  observe('largest-contentful-paint', (e) => { if (!inputSeen) v.lcp = e.renderTime || e.loadTime || e.startTime; });
  let windowValue = 0, windowStart = 0, last = 0;
  observe('layout-shift', (e) => {
    if (e.hadRecentInput) return;
    if (windowValue && e.startTime - last < 1000 && e.startTime - windowStart < 5000) windowValue += e.value;
    else { windowValue = e.value; windowStart = e.startTime; }
    last = e.startTime;
    v.cls = Math.max(v.cls, windowValue);
  });
  observe('event', (e) => { if (e.interactionId) { v.inp = Math.max(v.inp, e.duration); v.events++; } }, { durationThreshold: 16 });
  observe('first-input', (e) => { v.inp = Math.max(v.inp, e.duration); });
  addEventListener('pointerdown', () => { inputSeen = true; }, true);
  addEventListener('keydown', () => { inputSeen = true; }, true);
})();
`;

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

async function measure(browser, url) {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
  try {
    const page = await context.newPage();
    try {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    } catch { /* not Chromium */ }
    await page.addInitScript(OBSERVERS);
    const res = await page.goto(url, { waitUntil: 'load' });
    if (!res || res.status() >= 400) throw new E2eFailure(`GET ${url} → ${res?.status()}`);
    await page.waitForTimeout(800);
    const lcp = await page.evaluate(() => window.__vitals.lcp);
    // Interactions: a click on content, then keyboard focus moves.
    const box = await page.locator('main, body').first().boundingBox();
    if (box) await page.mouse.click(box.x + 5, box.y + Math.min(box.height - 1, 40));
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    await page.waitForTimeout(500);
    const v = await page.evaluate(() => window.__vitals);
    return { lcpMs: Math.round(lcp), cls: Number(v.cls.toFixed(4)), inpMs: Math.round(v.inp) };
  } finally {
    await context.close();
  }
}

async function main() {
  requireBuiltWorkspace();
  const update = process.argv.includes('--update-baseline');
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const routes = ROUTES[STARTER] ?? ['/'];
  const dir = await scaffoldStarter(STARTER);
  const results = {};
  try {
    buildStarter(dir);
    const browser = await launchBrowser();
    try {
      await withServer(dir, PORT, { NODE_ENV: 'production' }, async (base) => {
        for (const route of routes) {
          const runs = [];
          for (let i = 0; i < RUNS; i++) runs.push(await measure(browser, `${base}${route}`));
          results[route] = { lcpMs: median(runs.map((r) => r.lcpMs)), cls: median(runs.map((r) => r.cls)), inpMs: median(runs.map((r) => r.inpMs)) };
          console.log(`  ${route.padEnd(12)} LCP ${String(results[route].lcpMs).padStart(5)} ms   CLS ${results[route].cls.toFixed(3)}   INP≈ ${String(results[route].inpMs).padStart(4)} ms   (median of ${RUNS})`);
        }
      });
    } finally {
      await browser.close();
    }
  } finally {
    cleanup(dir, process.argv.includes('--keep'));
  }

  const key = STARTER;
  if (update) {
    baseline.starters = { ...baseline.starters, [key]: { recorded: new Date().toISOString().slice(0, 10), routes: results } };
    writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`\n✓ baseline for the ${key} starter written to perf/web-vitals-baseline.json — review and commit it`);
    return 0;
  }
  const { budgets, regression } = baseline;
  const stored = baseline.starters?.[key]?.routes ?? {};
  const failures = [];
  for (const [route, m] of Object.entries(results)) {
    if (m.lcpMs > budgets.lcpMs) failures.push(`${route}: LCP ${m.lcpMs} ms over the ${budgets.lcpMs} ms budget`);
    if (m.cls > budgets.cls) failures.push(`${route}: CLS ${m.cls} over the ${budgets.cls} budget`);
    if (m.inpMs > budgets.inpMs) failures.push(`${route}: INP ${m.inpMs} ms over the ${budgets.inpMs} ms budget`);
    const b = stored[route];
    if (!b) { failures.push(`${route}: no baseline (run with --update-baseline)`); continue; }
    if (m.lcpMs > b.lcpMs * regression.factor + regression.lcpSlackMs) failures.push(`${route}: LCP regressed ${b.lcpMs} → ${m.lcpMs} ms`);
    if (m.cls > b.cls + regression.clsSlack) failures.push(`${route}: CLS regressed ${b.cls} → ${m.cls}`);
    if (m.inpMs > b.inpMs * regression.factor + regression.inpSlackMs) failures.push(`${route}: INP regressed ${b.inpMs} → ${m.inpMs} ms`);
  }
  if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`);
    return 1;
  }
  console.log(`\n✓ web vitals within budget and baseline (${Object.keys(results).length} routes of the ${key} starter)`);
  return 0;
}

main().then((c) => process.exit(c), (e) => {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
