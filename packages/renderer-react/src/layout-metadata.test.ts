import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import type { RenderContext } from 'pledgestack-shared';
import { ReactRendererAdapter } from './index';

/** Every way of rendering a page must use its layout's title. */
describe('layout metadata reaches every render path', () => {
  const root = { filePath: '/app/layout.tsx', pattern: '/', isLayout: true };
  const route = { filePath: '/app/blog/[slug]/page.tsx', pattern: '/blog/:slug', isLayout: false, opengraphImageFilePath: '/app/blog/[slug]/opengraph-image.tsx' };
  const ctx = {
    match: { pathname: '/blog/hello', params: { slug: 'hello' }, route },
    siteUrl: 'https://a.test',
    tree: { root: { segment: '', layouts: [root], children: [] } },
    modules: new Map<string, unknown>([
      [root.filePath, { default: ({ children }: { children: unknown }) => createElement('main', null, children as never), metadata: { title: 'Admin', description: 'About' }, viewport: { width: 'device-width', colorScheme: 'dark' } }],
      [route.filePath, { default: () => createElement('p', null, 'hi') }],
    ]),
    searchParams: {},
  } as unknown as RenderContext;
  const renderer = new ReactRendererAdapter();
  const paths: Array<[string, () => Promise<string>]> = [
    ['renderToString', () => renderer.renderToString(ctx)],
    ['renderToStream', () => renderer.renderToStream(ctx)],
    ['renderToReadableStream', async () => new Response(await renderer.renderToReadableStream(ctx)).text()],
    ['renderRSCStream', async () => new Response(await renderer.renderRSCStream!({ ...ctx, rsc: true } as never)).text()],
  ];
  it.each(paths)('%s', async (_name, render) => {
    const html = await render();
    expect(html).toContain('<title>Admin</title>');
    expect(html).toContain('content="About"');
    expect(html).toContain('name="color-scheme" content="dark"');
    // Goals 201, 202: the page's own address, not the pattern.
    expect(html).toContain('<meta property="og:image" content="https://a.test/blog/hello/opengraph-image"');
    expect(html.match(/<title>|name="description"|property="og:title"|property="og:image"|name="twitter:card"/g)!.sort()).toEqual([...new Set(html.match(/<title>|name="description"|property="og:title"|property="og:image"|name="twitter:card"/g))].sort());
  });
});
