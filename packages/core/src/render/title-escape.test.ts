import { describe, it, expect } from 'vitest';
import { renderRSCToHTML } from './rsc';
import type { PledgeConfig, ResolvedRoute } from 'pledgestack-shared';
import type { RouteMatch, RouteTree, PageModule } from './rsc';

const PAYLOAD = '</title><script>alert(1)</script><title>';

function makeRoute(title?: string): ResolvedRoute {
  return {
    filePath: '/app/page.tsx',
    pattern: '/',
    mode: 'ssr',
    runtime: 'node',
    isLayout: false,
    isErrorBoundary: false,
    isLoading: false,
    isNotFound: false,
    metadata: title === undefined ? undefined : { title },
  } as ResolvedRoute;
}

function makeTree(route: ResolvedRoute): RouteTree {
  return {
    root: {
      pattern: '/',
      segment: '',
      children: [],
      route,
      layouts: [],
    },
  };
}

describe('metadata.title escaping (PJ-1)', () => {
  it('RSC shell escapes a malicious title — no script breakout', async () => {
    const modules = new Map<string, PageModule>([
      ['/app/page.tsx', { default: () => null }],
    ]);
    const match: RouteMatch = { pathname: '/', params: {}, route: makeRoute(PAYLOAD) };
    const html = await renderRSCToHTML({
      config: { rsc: true } as PledgeConfig,
      match,
      tree: makeTree(match.route),
      modules,
    });
    expect(html).not.toContain('</title><script>');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;/title&gt;');
  });

  it('RSC shell uses the default title when metadata.title is absent', async () => {
    const modules = new Map<string, PageModule>([
      ['/app/page.tsx', { default: () => null }],
    ]);
    const match: RouteMatch = { pathname: '/', params: {}, route: makeRoute() };
    const html = await renderRSCToHTML({
      config: { rsc: true } as PledgeConfig,
      match,
      tree: makeTree(match.route),
      modules,
    });
    expect(html).toContain('<title>PledgeStack App</title>');
  });
});
