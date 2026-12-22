/** @jsxImportSource pledgestack-html */
import { describe, expect, it } from 'vitest';
import type { AnyGenericModule, RenderContext, ResolvedRoute, RouteTree } from 'pledgestack-shared';
import { createHtmlRenderer } from './adapter';

function route(filePath: string, pattern: string, extra: Partial<ResolvedRoute> = {}): ResolvedRoute {
  return { filePath, pattern, mode: 'ssr', runtime: 'node', isLayout: false, isErrorBoundary: false, isLoading: false, isNotFound: false, ...extra } as ResolvedRoute;
}

const page = route('app/p/page.tsx', '/p', { errorFilePath: 'app/p/error.tsx' });
const tree = { root: { pattern: '/', segment: '', layouts: [], children: [
  { pattern: '/p', segment: 'p', layouts: [], children: [], route: page },
] } } as unknown as RouteTree;

/** PJR-3: error.tsx must not swallow redirect(), notFound() or HTTP errors. */
describe('HtmlRendererAdapter: control-flow errors skip error.tsx', () => {
  for (const [label, err] of [
    ['redirect()', Object.assign(new Error('Redirecting to /login'), { name: 'RedirectError', destination: '/login', status: 307 })],
    ['notFound()', Object.assign(new Error('Not Found'), { name: 'NotFoundError' })],
    ['HttpError', Object.assign(new Error('Forbidden'), { name: 'HttpError', status: 403 })],
  ] as const) {
    it(`${label} reaches the request handler`, async () => {
      const modules = new Map<string, AnyGenericModule>(Object.entries({
        'app/p/page.tsx': { default: async () => { throw err; } },
        'app/p/error.tsx': { default: ({ error }: { error: Error }) => <p>Failed: {error.message}</p> },
      }) as [string, AnyGenericModule][]);
      const ctx: RenderContext = { match: { pathname: '/p', params: {}, route: page }, tree, modules, searchParams: {} };
      await expect(createHtmlRenderer().renderToString(ctx)).rejects.toBe(err);
    });
  }
});
