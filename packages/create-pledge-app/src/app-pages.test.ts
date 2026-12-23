/** How scripts/new-app-check.mjs tells that a build left out a page. */
import { describe, expect, it } from 'vitest';
import { missingPages } from '../../../scripts/app-pages.mjs';

describe('new-app-check: every page is in the build', () => {
  const files = ['page.tsx', 'orders\\page.tsx', 'orders/[id]/page.tsx', 'orders/labels.ts', 'api/orders/route.ts', 'layout.tsx'];

  it('names a page that is missing, however many API routes there are', () => {
    const routes = ['app/page.tsx', 'app\\orders\\page.tsx', 'app/api/orders/route.ts', 'app/api/health/route.ts', 'app/api/more/route.ts'].map((file) => ({ file }));
    expect(missingPages(files, routes)).toEqual(['app/orders/[id]/page.tsx']);
    expect(missingPages(files, [...routes, { file: 'app/orders/[id]/page.tsx' }])).toEqual([]);
    expect(missingPages(files, [])).toHaveLength(3);
  });
});
