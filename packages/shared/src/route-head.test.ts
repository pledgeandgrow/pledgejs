import { describe, expect, it, vi } from 'vitest';
import { renderMetadataHeadTags, renderViewportMetaTags, resolveRouteHead, routePath } from './head-tags';

describe('resolveRouteHead: layouts first, then the page', () => {
  const layout = { metadata: { title: 'Admin', description: 'From the layout' }, viewport: { width: 'device-width', themeColor: '#000' } };

  it('a page without metadata takes the layout title and description', async () => {
    const { metadata, viewport } = await resolveRouteHead({}, [layout], {});
    expect(metadata).toMatchObject({ title: 'Admin', description: 'From the layout' });
    expect(viewport).toEqual({ width: 'device-width', themeColor: '#000' });
    expect(renderMetadataHeadTags(metadata, {} as never)).toContain('<title>Admin</title>');
  });

  it('the page wins, field by field, and nested layouts win over the root', async () => {
    const nested = { metadata: { title: 'Docs' } };
    const page = { generateMetadata: (p: Record<string, string>) => ({ title: `Post ${p.id}` }), viewport: { themeColor: '#fff' } };
    expect((await resolveRouteHead({}, [layout, undefined, nested], {})).metadata.title).toBe('Docs');
    const { metadata, viewport } = await resolveRouteHead(page, [layout, nested], { id: '7' });
    expect(metadata).toMatchObject({ title: 'Post 7', description: 'From the layout' });
    expect(viewport).toEqual({ width: 'device-width', themeColor: '#fff' });
  });

  it('a generateMetadata that throws falls back to the static export', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = { metadata: { title: 'Static' }, generateMetadata: () => { throw new Error('db down'); } };
    expect((await resolveRouteHead(page, [layout], {})).metadata.title).toBe('Static');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('social tags and absolute addresses (goals 201, 202, 205, 206, 211)', () => {
  const route = { pattern: '/blog/:slug', opengraphImageFilePath: '/app/blog/[slug]/opengraph-image.tsx', twitterImageFilePath: '/app/blog/[slug]/twitter-image.tsx' } as never;
  const layout = {
    metadata: { title: 'Admin', description: 'All of it', openGraph: { title: 'Admin', description: 'All of it', siteName: 'Acme', images: ['/og.png'] }, twitter: { card: 'summary', title: 'Admin' } },
  };
  const head = async (page: unknown, site = { route, siteUrl: 'https://acme.test' } as { route?: never; siteUrl?: string }, params = { slug: 'a b' } as Record<string, string>) =>
    (await resolveRouteHead(page, [layout], params, undefined, site)).metadata;

  it("the page's own image comes first, at its real address, absolute", async () => {
    const m = await head({});
    expect(m.openGraph?.images).toEqual(['https://acme.test/blog/a%20b/opengraph-image', 'https://acme.test/og.png']);
    expect(m.twitter?.images).toEqual(['https://acme.test/blog/a%20b/twitter-image']);
  });

  it('without siteUrl the addresses stay relative', async () => {
    expect((await head({}, { route })).openGraph?.images?.[0]).toBe('/blog/a%20b/opengraph-image');
  });

  it('a page with its own title is shared under it, not under the layout title', async () => {
    const m = await head({ metadata: { title: 'Post', description: 'One' } });
    expect(m.openGraph).toMatchObject({ title: 'Post', description: 'One', siteName: 'Acme' });
    expect(m.twitter).toMatchObject({ card: 'summary', title: 'Post', description: 'One' });
    const own = await head({ metadata: { title: 'Post', openGraph: { title: 'Read me' } } });
    expect(own.openGraph?.title).toBe('Read me');
    expect(own.twitter?.title).toBe('Read me');
  });

  it('canonical and og:url become absolute; absolute ones are kept', async () => {
    const m = await head({ metadata: { alternates: { canonical: '/pic' }, openGraph: { url: 'https://other.test/x' } } });
    expect(m.alternates?.canonical).toBe('https://acme.test/pic');
    expect(m.openGraph?.url).toBe('https://other.test/x');
  });

  it('one theme colour when both the metadata and the viewport set it', async () => {
    const { metadata, viewport } = await resolveRouteHead({ metadata: { themeColor: '#111' }, viewport: { themeColor: '#222' } }, [], {});
    expect(renderMetadataHeadTags(metadata, {} as never) + renderViewportMetaTags(viewport)).toBe(
      '<title>PledgeStack App</title><meta name="theme-color" content="#222" />',
    );
  });

  it('routePath fills params, catch-alls included', () => {
    expect(routePath('/')).toBe('/');
    expect(routePath('/docs/*rest', { rest: 'a/b c' })).toBe('/docs/a/b%20c');
    expect(routePath('/docs/*rest', {})).toBe('/docs');
  });
});
