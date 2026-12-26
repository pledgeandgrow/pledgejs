import { afterEach, describe, expect, it } from 'vitest';
import { testApp, type TestApp } from '../../../../test/app';
import { refuseServerParts, serverParts } from './deploy-static';

let app: TestApp;
afterEach(() => app.remove());

describe('pledge deploy on a static host', () => {
  it('names every part of the app the host would leave out', async () => {
    app = testApp({
      'app/page.tsx': '', 'app/layout.tsx': '', 'app/not-found.tsx': '', 'app/(shop)/about/page.tsx': '', 'app/cart/page.tsx': '',
      'app/blog/[slug]/page.tsx': '', 'app/docs/[...path]/page.tsx': '', 'app/users/[id]/page.tsx': '', 'app/api/pay/route.ts': '', 'guard.ts': '',
      '.pledge/static/index.html': '', '.pledge/static/about.html': '', '.pledge/static/blog/one.html': '', '.pledge/static/docs/a/b.html': '',
    }, { middlewarePath: 'guard.ts' });
    expect((await serverParts(app.config)).sort()).toEqual([
      'app/api/pay/route.ts: /api/pay is an API route',
      'app/cart/page.tsx: /cart is rendered per request',
      'app/users/[id]/page.tsx: /users/:id is rendered per request',
      'guard.ts: middleware runs on the server, so what it protects would be open',
    ]);
    await expect(refuseServerParts(app.config)).rejects.toThrow(/needs its server[\s\S]*\/cart[\s\S]*--force/);
  });

  it('lets a static site through', async () => {
    app = testApp({ 'app/page.tsx': '', 'app/guide/page.mdx': '# Hi', '.pledge/static/index.html': '', '.pledge/static/guide.html': '' });
    await expect(refuseServerParts(app.config)).resolves.toBeUndefined();
  });
});
