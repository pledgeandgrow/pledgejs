import { describe, it, expect } from 'vitest';
import { renderRSCToHTML } from './rsc';
import { wrapRustSSRHtml } from './rust-ssr';
import type { PledgeConfig, ResolvedRoute, PledgeManifest } from 'pledgestack-shared';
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

  it('wrapRustSSRHtml escapes a malicious title', () => {
    const manifest = { routes: [] } as unknown as PledgeManifest;
    const html = wrapRustSSRHtml('<p>x</p>', makeRoute(PAYLOAD), manifest, []);
    expect(html).not.toContain('</title><script>');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;/title&gt;');
  });

  it('wrapRustSSRHtml escapes </script> inside serialized manifest and boundary JSON', () => {
    const manifest = {
      routes: [],
      note: '</script><script>alert(1)</script>',
    } as unknown as PledgeManifest;
    const html = wrapRustSSRHtml('<p>x</p>', makeRoute(), manifest, [
      { id: '</script><script>alert(1)</script>', resolved: true },
    ]);
    // JSON script blocks must not contain a literal closing tag — the
    // escaped form may keep "script>" but never "</script" raw inside data.
    const scriptBlocks = html.match(/<script id="[^"]+" type="application\/json">[\s\S]*?<\/script>/g) ?? [];
    expect(scriptBlocks.length).toBeGreaterThanOrEqual(2);
    for (const block of scriptBlocks) {
      const inner = block.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
      expect(inner).not.toContain('</script>');
      expect(inner).not.toContain('<script>');
    }
  });

  it('wrapRustSSRHtml omits the title element entirely when metadata.title is absent', () => {
    const manifest = { routes: [] } as unknown as PledgeManifest;
    const html = wrapRustSSRHtml('<p>x</p>', makeRoute(), manifest, []);
    expect(html).not.toContain('<title>');
  });
});
