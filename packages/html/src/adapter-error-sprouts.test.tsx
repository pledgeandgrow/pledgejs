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

const rootLayout = route('app/layout.tsx', '/', { isLayout: true });
const page = route('app/p/page.tsx', '/p', { errorFilePath: 'app/p/error.tsx' });
const tree = {
  root: { pattern: '/', segment: '', layouts: [rootLayout], children: [
    { pattern: '/p', segment: 'p', layouts: [], children: [], route: page },
  ] },
} as unknown as RouteTree;

const Late = sprout('Late', () => createElement('span', null, 'late'));

/** 2026-12-17 audit #47: sprouts from siblings still rendering after the error leaked onto the error page. */
describe('HtmlRendererAdapter: error page sprouts', () => {
  it('a sibling that finishes after the failure does not add its sprout to the error page', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Slow = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return <Late />;
    };
    const Fails = async () => { throw new Error('boom'); };
    const modules = new Map<string, AnyGenericModule>(Object.entries({
      'app/layout.tsx': { default: ({ children }: { children: Child }) => <main>{children}</main> },
      'app/p/page.tsx': { default: () => <div><Slow /><Fails /></div> },
      // The error page awaits long enough for the sibling to finish.
      'app/p/error.tsx': { default: async ({ error }: { error: Error }) => {
        await new Promise((r) => setTimeout(r, 50));
        return <p>Failed: {error.message}</p>;
      } },
    }) as [string, AnyGenericModule][]);
    const ctx: RenderContext = { match: { pathname: '/p', params: {}, route: page }, tree, modules, searchParams: {} };
    const out = await createHtmlRenderer().renderToString(ctx);
    expect(out).toContain('<p>Failed: boom</p>');
    expect(out).not.toContain('Late');
    expect(out).not.toContain('/__pledge__/client.js');
    quiet.mockRestore();
  });
});
