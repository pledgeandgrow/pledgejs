// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { prefetchRouteChunks, resetPrefetchedChunks, routeChunksOf, setPrefetchBudget } from './navigation';

/** ROADMAP-2 goal 111 (browser proof: e2e/client/link-prefetch.spec.ts). */
afterEach(() => {
  resetPrefetchedChunks();
  setPrefetchBudget({ perPage: 8, total: 48 });
  document.head.replaceChildren();
});

const page = (chunks: string[]) =>
  `<html><head>${chunks.map((c) => `<link rel="modulepreload" href="${c}">`).join('')}<script type="module" src="/c/entry.js"></script><link rel="stylesheet" href="/x.css"></head><body></body></html>`;

describe('route chunk prefetch', () => {
  it('reads the same-origin module chunks of a page, in order, without duplicates', () => {
    const html = page(['/c/a.js', 'https://cdn.example/evil.js', '/c/b.js?v=1&amp;x=2', '/c/a.js', 'javascript:alert(1)']);
    expect(routeChunksOf(html, 'http://localhost:3000')).toEqual(['/c/a.js', '/c/b.js?v=1&x=2', '/c/entry.js']);
  });

  it('stays within the per-page and total budget and never preloads a chunk twice', () => {
    setPrefetchBudget({ perPage: 2, total: 3 });
    expect(prefetchRouteChunks(page(['/c/1.js', '/c/2.js', '/c/3.js']))).toEqual(['/c/1.js', '/c/2.js']);
    expect(prefetchRouteChunks(page(['/c/1.js', '/c/4.js', '/c/5.js']))).toEqual(['/c/4.js']);
    expect(prefetchRouteChunks(page(['/c/6.js']))).toEqual([]);
    expect(document.head.querySelectorAll('link[rel="modulepreload"][data-pledge-prefetch]')).toHaveLength(3);
  });

  it('skips chunks the document already loads', () => {
    const s = document.createElement('script');
    s.type = 'module';
    s.src = '/c/entry.js';
    document.head.appendChild(s);
    expect(prefetchRouteChunks(page(['/c/a.js']))).toEqual(['/c/a.js']);
  });
});
