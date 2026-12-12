/**
 * Typed links (ROADMAP-2 goal 125). The registry below is what
 * `generateRouteTypes()` writes to `.pledge/__pledge_route_types.d.ts`
 * (see packages/core/src/router/route-types.test.ts). Each
 * `@ts-expect-error` must stay an error.
 */
import { Link } from 'pledgestack-client';
import { redirect } from 'pledgestack-server';
import { route, safeUrl } from 'pledgestack-shared';

declare global {
  interface PledgeStackRoutes {
    '/': Record<string, never>;
    '/dashboard': Record<string, never>;
    '/login': Record<string, never>;
    '/blog/:slug': { slug: string };
    '/shop/:category/:id': { category: string; id: string };
    '/docs/*path': { path: string[] };
  }
}

declare const slug: string;
declare const anyString: string;

// Real routes, literal or template, with an optional query or hash.
export const ok = [
  <Link href="/">home</Link>,
  <Link href="/dashboard?tab=orders">dashboard</Link>,
  <Link href="/blog/hello-world">post</Link>,
  <Link href={`/blog/${slug}`}>post</Link>,
  <Link href="/shop/shoes/42#reviews">item</Link>,
  <Link href="/docs/guide/install">docs</Link>,
  <Link href={route('/blog/:slug', { slug })}>post</Link>,
  <Link href="https://pledgestack.dev">external</Link>,
];
redirect('/login');
redirect(`/blog/${slug}`);
redirect(route('/shop/:category/:id', { category: 'shoes', id: '42' }));
redirect(safeUrl(anyString, { base: 'https://app.example.com' }));
route('/dashboard');

// ── Unknown routes ─────────────────────────────────────────────────────
// @ts-expect-error -- no such route
export const unknown = <Link href="/blgo/hello">typo</Link>;
// @ts-expect-error -- no such route
redirect('/settings');
// @ts-expect-error -- route() takes registered patterns only
route('/settings');
// @ts-expect-error -- an unchecked string is not a known route
export const raw = <Link href={anyString}>raw</Link>;

// ── Missing params ─────────────────────────────────────────────────────
// @ts-expect-error -- /blog/:slug needs a slug
export const noSlug = <Link href="/blog/">post</Link>;
// @ts-expect-error -- /shop/:category/:id needs both params
redirect('/shop/shoes');
// @ts-expect-error -- params are required for a dynamic pattern
route('/blog/:slug');
// @ts-expect-error -- the id param is missing
route('/shop/:category/:id', { category: 'shoes' });
// @ts-expect-error -- catch-all needs at least one segment
redirect('/docs');
