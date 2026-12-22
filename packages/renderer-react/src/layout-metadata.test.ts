import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import type { RenderContext } from 'pledgestack-shared';
import { ReactRendererAdapter } from './index';

/** Every way of rendering a page must use its layout's title. */
describe('layout metadata reaches every render path', () => {
  const root = { filePath: '/app/layout.tsx', pattern: '/', isLayout: true };
  const route = { filePath: '/app/page.tsx', pattern: '/', isLayout: false };
  const ctx = {
    match: { pathname: '/', params: {}, route },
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
  });
});
