/** @jsxImportSource pledgestack-html */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { sprout } from 'pledgestack-client';
import type { AnyGenericModule, RenderContext, ResolvedRoute, RouteTree } from 'pledgestack-shared';
import { createHtmlRenderer } from './adapter';
import type { Child } from './node';

function route(filePath: string, pattern: string, extra: Partial<ResolvedRoute> = {}): ResolvedRoute {
  return { filePath, pattern, mode: 'ssr', runtime: 'node', isLayout: false, isErrorBoundary: false, isLoading: false, isNotFound: false, ...extra } as ResolvedRoute;
}

const rootLayout = route('app/layout.tsx', '/', { isLayout: true, notFoundFilePath: 'app/not-found.tsx' });
const ordersLayout = route('app/orders/layout.tsx', '/orders', { isLayout: true });
const page = route('app/orders/[id]/page.tsx', '/orders/[id]', { templateFilePath: 'app/orders/[id]/template.tsx' });

const tree: RouteTree = {
  root: {
    pattern: '/', segment: '', layouts: [rootLayout], children: [
      { pattern: '/orders', segment: 'orders', layouts: [ordersLayout], children: [
        { pattern: '/orders/[id]', segment: '[id]', layouts: [], children: [], route: page },
      ] },
    ],
  },
} as unknown as RouteTree;

const Total = sprout('Total', ({ cents }: { cents: number }) => createElement('output', null, (cents / 100).toFixed(2)));

function ctx(pageDefault: (p: { params: Record<string, string>; searchParams: Record<string, string> }) => Child | Promise<Child>, extra: Record<string, AnyGenericModule> = {}): RenderContext {
  const modules = new Map<string, AnyGenericModule>(Object.entries({
    'app/layout.tsx': { default: ({ children }: { children: Child }) => <section class="root">{children}</section>, metadata: { title: 'Shop', description: 'Root' } },
    'app/orders/layout.tsx': { default: ({ children }: { children: Child }) => <div class="orders">{children}</div>, metadata: { title: 'Orders' } },
    'app/orders/[id]/template.tsx': { default: ({ children }: { children: Child }) => <article>{children}</article> },
    'app/orders/[id]/page.tsx': { default: pageDefault, generateMetadata: async (params: Record<string, string>) => ({ title: `Order ${params.id} <x>` }) },
    'app/not-found.tsx': { default: () => <p>Nothing here</p> },
    ...extra,
  }) as [string, AnyGenericModule][]);
  return { match: { pathname: '/orders/7', params: { id: '7' }, route: page }, tree, modules, searchParams: { tab: 'items' } };
}

describe('HtmlRendererAdapter', () => {
  const adapter = createHtmlRenderer();

  it('renders the error.tsx of a failing page inside its layouts', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const c = ctx(() => { throw new Error('db down'); }, {
      'app/orders/[id]/error.tsx': { default: ({ error }: { error: Error }) => <p role="alert">Failed: {error.message}</p> },
    });
    c.match = { ...c.match, route: { ...page, errorFilePath: 'app/orders/[id]/error.tsx' } };
    const out = await adapter.renderToString(c);
    expect(out).toContain('<section class="root"><div class="orders"><p role="alert">Failed: db down</p></div></section>');
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });

  it('without an error.tsx the render error reaches the server', async () => {
    await expect(adapter.renderToString(ctx(() => { throw new Error('db down'); }))).rejects.toThrow('db down');
  });

  it('renders page, template and layouts (root outermost) with merged metadata', async () => {
    const out = await adapter.renderToString(ctx(async ({ params, searchParams }) => <h1>Order {params.id} ({searchParams.tab})</h1>));
    expect(out).toContain('<div id="__pledge_root__"><section class="root"><div class="orders"><article><h1>Order 7 (items)</h1></article></div></section></div>');
    expect(out).toContain('<title>Order 7 &lt;x&gt;</title>');
    expect(out).toContain('<meta name="description" content="Root" />');
    expect(out.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('ships no script on a page without sprouts', async () => {
    const out = await adapter.renderToString(ctx(() => <p>static</p>));
    expect(out).not.toContain('<script');
    expect(out).not.toContain('__PLEDGE_ROUTE__');
  });

  it('adds the client tag (replaced by the page entries) when a sprout renders', async () => {
    const out = await adapter.renderToString(ctx(() => <p>Total: <Total cents={1234} /></p>));
    expect(out).toContain('<pledge-sprout data-sprout="Total" data-grow="visible" data-props="{&quot;cents&quot;:1234}"><output>12.34</output></pledge-sprout>');
    expect(out).toContain('<script type="module" src="/__pledge__/client.js"></script>');
  });

  it('hoists a root layout that renders the whole document', async () => {
    const c = ctx(() => <p>x</p>, {
      'app/layout.tsx': { default: ({ children }: { children: Child }) => <html lang="fr"><head><link rel="icon" href="/i.png" /></head><body>{children}</body></html> },
    } as Record<string, AnyGenericModule>);
    const out = await adapter.renderToString(c);
    expect(out).toContain('<link rel="icon" href="/i.png">');
    expect(out.match(/<html/g)).toHaveLength(1);
  });

  it('lets render errors propagate (redirect()/notFound() are handled by the server)', async () => {
    await expect(adapter.renderToString(ctx(() => { throw new Error('boom'); }))).rejects.toThrow('boom');
  });

  it('renders the nearest not-found file inside the layouts, noindex', async () => {
    const out = await adapter.renderNotFound(ctx(() => null));
    expect(out).toContain('<section class="root"><div class="orders"><p>Nothing here</p></div></section>');
    expect(out).toContain('<meta name="robots" content="noindex" />');
  });

  it('streams the same document', async () => {
    const stream = await adapter.renderToReadableStream(ctx(() => <p>s</p>));
    const text = await new Response(stream).text();
    expect(text).toContain('<p>s</p>');
  });
});
