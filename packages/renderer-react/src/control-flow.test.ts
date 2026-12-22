/**
 * PJR-1/6/7/9: control-flow errors from an async page reject the render
 * (never a 200 with the loading fallback), async layouts render, streamed
 * shells carry the route data, and the 5 s fallback timer is cleared.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, Suspense, type ReactNode } from 'react';
import type { AnyGenericModule, RenderContext, ResolvedRoute, RouteTree } from 'pledgestack-shared';
import { ReactRendererAdapter } from './index';

function route(pattern: string, filePath: string, extra: Partial<ResolvedRoute> = {}): ResolvedRoute {
  return { pattern, filePath, mode: 'ssr', runtime: 'node', isLayout: false, isErrorBoundary: false, isLoading: false, isNotFound: false, ...extra } as ResolvedRoute;
}

function ctxFor(page: unknown, opts: { layout?: unknown; loading?: boolean; params?: Record<string, string> } = {}): RenderContext {
  const pageRoute = route('/p', '/app/p/page.tsx', opts.loading ? { loadingFilePath: '/app/p/loading.tsx' } : {});
  const layoutRoute = route('/', '/app/layout.tsx', { isLayout: true });
  const modules = new Map<string, AnyGenericModule>();
  modules.set(pageRoute.filePath, page as AnyGenericModule);
  if (opts.loading) modules.set('/app/p/loading.tsx', { default: () => 'loading…' } as unknown as AnyGenericModule);
  if (opts.layout) modules.set(layoutRoute.filePath, opts.layout as AnyGenericModule);
  const tree = { root: { pattern: '/', segment: '', children: [], layouts: opts.layout ? [layoutRoute] : [] } } as RouteTree;
  return { match: { pathname: '/p', params: opts.params ?? {}, route: pageRoute }, tree, modules, searchParams: {} };
}

const adapter = new ReactRendererAdapter();
const forbidden = () => Object.assign(new Error('Forbidden'), { name: 'HttpError', status: 403 });

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('async page under loading.tsx', () => {
  it('renderToReadableStream rejects with the HttpError instead of streaming a 200 shell', async () => {
    const err = forbidden();
    const ctx = ctxFor({ default: async () => { throw err; } }, { loading: true });
    await expect(adapter.renderToReadableStream(ctx)).rejects.toBe(err);
  });

  it('renderToStream rejects with the HttpError', async () => {
    const err = forbidden();
    const ctx = ctxFor({ default: async () => { throw err; } }, { loading: true });
    await expect(adapter.renderToStream(ctx)).rejects.toBe(err);
  });

  it('renderToStream rejects a redirect thrown inside a Suspense boundary after the shell', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = Object.assign(new Error('Redirecting'), { name: 'RedirectError' });
    const Late = async (): Promise<ReactNode> => { await new Promise((r) => setTimeout(r, 5)); throw err; };
    const ctx = ctxFor({ default: () => createElement(Suspense, { fallback: 'wait' }, createElement(Late)) });
    await expect(adapter.renderToStream(ctx)).rejects.toBe(err);
  });

  it('an ordinary error still renders through React as before (not thrown early)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = ctxFor({ default: async () => { throw new Error('boom'); } }, { loading: true });
    const stream = await adapter.renderToReadableStream(ctx);
    expect(await new Response(stream).text()).toContain('loading…');
  });
});

describe('streamed shells carry the route data (PJR-7)', () => {
  it('renderToReadableStream emits __pledge_route__ with the params', async () => {
    const ctx = ctxFor({ default: async ({ params }: { params: { id: string } }) => `item ${params.id}` }, { loading: true, params: { id: '4' } });
    const html = await new Response(await adapter.renderToReadableStream(ctx)).text();
    expect(html).toContain('<script type="application/json" id="__pledge_route__">{"params":{"id":"4"},"searchParams":{},"pattern":"/p"}</script>');
  });
});

describe('async layout with a sync page (PJR-6)', () => {
  it('renderToString awaits the layout', async () => {
    const ctx = ctxFor({ default: () => 'page body' }, {
      layout: { default: async ({ children }: { children: ReactNode }) => { await Promise.resolve(); return createElement('main', null, children); } },
    });
    expect(await adapter.renderToString(ctx)).toContain('<main>page body</main>');
  });
});

describe('fallback timer (PJR-9)', () => {
  it('renderToStream leaves no 5 s timer behind once the shell is ready', async () => {
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    const ctx = ctxFor({ default: () => 'quick' });
    const html = await adapter.renderToStream(ctx);
    expect(html).toContain('quick');
    expect(clear).toHaveBeenCalled();
  });
});
