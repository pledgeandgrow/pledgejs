// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { VirtualList, virtualWindow } from './react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * ROADMAP-2 goal 132: 50k client-side rows. The frame-budget benchmark runs
 * in Chromium (e2e/perf/virtual-list.spec.ts); jsdom checks the DOM window.
 */
const ROWS = Array.from({ length: 50_000 }, (_, i) => ({ id: `o${i}`, customer: `Customer ${i}`, total: i * 3 }));

describe('virtualized list (goal 132)', () => {
  it('computes the window for a scroll position', () => {
    expect(virtualWindow({ count: 50_000, rowHeight: 32, viewportHeight: 640, scrollTop: 0, overscan: 5 })).toEqual({ start: 0, end: 26, offsetTop: 0, totalHeight: 1_600_000 });
    expect(virtualWindow({ count: 50_000, rowHeight: 32, viewportHeight: 640, scrollTop: 32_000, overscan: 5 })).toMatchObject({ start: 995, end: 1026 });
    // Past the end clamps to the last page.
    expect(virtualWindow({ count: 50_000, rowHeight: 32, viewportHeight: 640, scrollTop: 9e9, overscan: 5 })).toMatchObject({ end: 50_000 });
    expect(virtualWindow({ count: 0, rowHeight: 32, viewportHeight: 640, scrollTop: 0 })).toMatchObject({ start: 0, end: 0 });
  });

  it('mounts a 50k-row list as a small window and follows the scroll position', async () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    const list = () => (
      <VirtualList items={ROWS} rowHeight={32} height={640} label="Orders" getKey={(r) => r.id} renderRow={(r) => <span>{r.customer} — {r.total}</span>} />
    );
    await act(async () => root.render(list()));
    const viewport = el.querySelector('[data-pledge-virtual]') as HTMLElement;
    expect(viewport.querySelectorAll('[role="listitem"]').length).toBeLessThanOrEqual(40);
    expect(viewport.textContent).toContain('Customer 0 — 0');

    for (const top of [32_000, 640_000, 1_599_360, 800_000, 16]) {
      await act(async () => {
        viewport.scrollTop = top;
        viewport.dispatchEvent(new Event('scroll'));
      });
      expect(viewport.querySelectorAll('[role="listitem"]').length).toBeLessThanOrEqual(40);
    }
    expect(viewport.textContent).toContain('Customer 0 — 0');
    await act(async () => {
      viewport.scrollTop = 1_599_360;
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(viewport.textContent).toContain('Customer 49999');
    const last = viewport.querySelector('[aria-posinset="50000"]');
    expect(last?.getAttribute('aria-setsize')).toBe('50000');

    await act(async () => root.unmount());
    el.remove();
  });
});
