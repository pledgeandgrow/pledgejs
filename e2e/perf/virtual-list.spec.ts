/**
 * ROADMAP-2 goal 132: benchmark — `<VirtualList>` from @pledgestack/kit/react
 * renders and scrolls 50k rows within a 16 ms frame budget in Chromium.
 * The component is bundled with esbuild (React production build) and run
 * from a blank page; no server is involved.
 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const FRAME_MS = 16;

const ENTRY = `
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { VirtualList } from '@pledgestack/kit/react';
const rows = Array.from({ length: 50000 }, (_, i) => ({ id: 'o' + i, customer: 'Customer ' + i, total: i * 3 }));
const el = document.getElementById('app');
const root = createRoot(el);
const list = () => h(VirtualList, { items: rows, rowHeight: 32, height: 640, label: 'Orders', getKey: (r) => r.id, renderRow: (r) => h('span', null, r.customer + ' — ' + r.total) });
window.bench = {
  mount() {
    const t = performance.now();
    flushSync(() => root.render(list()));
    return performance.now() - t;
  },
  // Time from the scroll event until the DOM shows the row at that offset
  // (React may commit synchronously or in a following task).
  async scroll(top) {
    const v = el.querySelector('[data-pledge-virtual]');
    const want = 'Customer ' + Math.floor(Math.min(top, 50000 * 32 - 640) / 32) + ' ';
    const t = performance.now();
    v.scrollTop = top;
    flushSync(() => v.dispatchEvent(new Event('scroll')));
    while (!el.textContent.includes(want)) await new Promise((r) => setTimeout(r, 0));
    return performance.now() - t;
  },
  rows: () => el.querySelectorAll('[role="listitem"]').length,
  text: () => el.textContent,
};
`;

test('benchmark: 50k rows mount and scroll within a 16 ms frame budget', async ({ page }) => {
  const root = resolve(__dirname, '../..').replace(/\\/g, '/');
  const out = await build({
    stdin: { contents: ENTRY, resolveDir: `${root}/packages/kit`, loader: 'js' },
    bundle: true,
    format: 'iife',
    write: false,
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: { '@pledgestack/kit/react': `${root}/packages/kit/src/react.tsx` },
    jsx: 'automatic',
    logLevel: 'silent',
  });
  await page.setContent('<!doctype html><html><body><div id="app"></div></body></html>');
  await page.addScriptTag({ content: out.outputFiles[0].text });
  const mountMs = await page.evaluate(() => (window as unknown as { bench: { mount(): number } }).bench.mount());
  const bench = (top: number) => page.evaluate((t) => (window as unknown as { bench: { scroll(t: number): number } }).bench.scroll(t), top);
  const times: number[] = [];
  for (const top of [32_000, 640_000, 1_599_360, 800_000, 16, 400_000, 1_200_000, 64]) times.push(await bench(top));
  const rows = await page.evaluate(() => (window as unknown as { bench: { rows(): number } }).bench.rows());
  console.log(`[goal 132] mount ${mountMs.toFixed(2)} ms; scroll ${times.map((t) => t.toFixed(2)).join(' / ')} ms; ${rows} DOM rows`);
  expect(rows).toBeLessThanOrEqual(40);
  expect(mountMs).toBeLessThan(FRAME_MS);
  expect(Math.max(...times)).toBeLessThan(FRAME_MS);
  await bench(1_599_360);
  expect(await page.evaluate(() => (window as unknown as { bench: { text(): string } }).bench.text())).toContain('Customer 49999');
});
