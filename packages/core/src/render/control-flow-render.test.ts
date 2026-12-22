/**
 * Built-in render paths (PJR-1, PJR-6, PJR-7, PJR-8): PPR dynamic holes
 * carry this request's route data and refuse a late notFound()/redirect();
 * not-found pages render async layouts; the buffered stream passes the CSP
 * nonce on to the renderer adapter.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement, Suspense } from 'react';
import type { PledgeConfig, ResolvedRoute } from 'pledgestack-shared';

const seen: Array<Record<string, unknown>> = [];
vi.mock('./renderer-manager', () => ({
  isRendererInitialized: () => true,
  isHtmlRenderer: () => false,
  getRenderer: () => ({
    renderToStream: async (ctx: Record<string, unknown>) => { seen.push(ctx); return '<html></html>'; },
    renderToString: async (ctx: Record<string, unknown>) => { seen.push(ctx); return '<html></html>'; },
  }),
}));

import { createRouter } from '../router/router';
import { renderDynamicHoles } from './ppr';
import { renderNotFound, renderSSR } from './server';
import { renderSSRStream } from './stream';

function route(pattern: string, extra: Partial<ResolvedRoute> = {}): ResolvedRoute {
  return {
    filePath: `/app${pattern === '/' ? '' : pattern}/page.tsx`,
    pattern, mode: 'ssr', runtime: 'node',
    isLayout: false, isErrorBoundary: false, isLoading: false, isNotFound: false,
    ...extra,
  } as ResolvedRoute;
}

const config = {} as PledgeConfig;

async function read(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe('renderDynamicHoles (PPR)', () => {
  it("replaces the shell's frozen route data with this request's", async () => {
    const page = route('/items/:id');
    const router = createRouter([page], config);
    const match = router.match('/items/9')!;
    const shell = '<!DOCTYPE html><html><head></head><body><div id="__pledge_root__" data-ppr="1"></div>\n  <script type="application/json" id="__pledge_route__">{"params":{},"searchParams":{},"pattern":"/items/:id"}</script>\n</body></html>';
    const modules = new Map<string, unknown>([[page.filePath, { default: ({ params }: { params: { id: string } }) => `item ${params.id}` }]]);
    const html = await read(await renderDynamicHoles({
      config, match, tree: router.tree, modules: modules as never, staticShell: shell, searchParams: { q: 'x' }, isPrerender: false,
    }));
    expect(html).toContain('item 9');
    const blocks = html.match(/id="__pledge_route__">([^<]*)</g) ?? [];
    expect(blocks).toHaveLength(1);
    expect(html).toContain('{"params":{"id":"9"},"searchParams":{"q":"x"},"pattern":"/items/:id"}');
  });

  it('rejects when notFound() is thrown inside a Suspense boundary after the shell', async () => {
    const page = route('/late');
    const router = createRouter([page], config);
    const match = router.match('/late')!;
    const notFound = Object.assign(new Error('Not Found'), { name: 'NotFoundError' });
    const Late = async () => { await new Promise((r) => setTimeout(r, 5)); throw notFound; };
    const Page = () => createElement(Suspense, { fallback: 'loading' }, createElement(Late));
    const modules = new Map<string, unknown>([[page.filePath, { default: Page }]]);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(renderDynamicHoles({ config, match, tree: router.tree, modules: modules as never, isPrerender: false })).rejects.toBe(notFound);
    errors.mockRestore();
  });
});

describe('renderNotFound with an async layout (PJR-6)', () => {
  it('renders the not-found page inside the async layout', async () => {
    const layout = route('/', { isLayout: true, filePath: '/app/layout.tsx', notFoundFilePath: '/app/not-found.tsx' });
    const page = route('/', { notFoundFilePath: '/app/not-found.tsx' });
    const router = createRouter([layout, page], config);
    const match = router.match('/')!;
    const modules = new Map<string, unknown>([
      ['/app/layout.tsx', { default: async ({ children }: { children: unknown }) => { await Promise.resolve(); return createElement('main', null, children as never); } }],
      ['/app/not-found.tsx', { default: () => 'nothing here' }],
    ]);
    const html = await renderNotFound({ config, match, tree: router.tree, modules: modules as never });
    expect(html).toContain('<main>nothing here</main>');
  });
});

describe('renderer adapter receives the security context (PJR-8)', () => {
  it('renderSSRStream and renderSSR pass security through', async () => {
    const page = route('/');
    const router = createRouter([page], config);
    const match = router.match('/')!;
    const security = { cspNonce: 'n0nce' };
    seen.length = 0;
    await renderSSRStream({ config, match, tree: router.tree, modules: new Map(), security });
    await renderSSR({ config, match, tree: router.tree, modules: new Map(), security });
    expect(seen).toHaveLength(2);
    for (const ctx of seen) expect(ctx.security).toEqual(security);
  });
});
