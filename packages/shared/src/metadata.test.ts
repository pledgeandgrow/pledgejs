import { describe, expect, it } from 'vitest';
import type { HeadMetadata } from './metadata';
import { renderMetadataHeadTags, resolveRouteHead } from './head-tags';

const route = { pattern: '/blog/:slug' } as never;
const head = async (page: HeadMetadata, layouts: HeadMetadata[] = [], site: object = { route, siteUrl: 'https://acme.test' }) =>
  (await resolveRouteHead({ metadata: page }, layouts.map((metadata) => ({ metadata })), { slug: 'a' }, undefined, site)).metadata;

describe('title templates', () => {
  const root: HeadMetadata = { title: { template: '%s · Acme', default: 'Acme' } };
  it('a layout frames the titles below it, and names pages without one', async () => {
    expect((await head({ title: 'Prices' }, [root])).title).toBe('Prices · Acme');
    expect((await head({}, [root])).title).toBe('Acme');
    expect((await head({ title: '$& 100%' }, [root])).title).toBe('$& 100% · Acme');
  });
  it('a nested layout replaces the template; `absolute` leaves it', async () => {
    const docs: HeadMetadata = { title: { template: '%s · Docs', default: 'Docs' } };
    expect((await head({ title: 'Install' }, [root, docs])).title).toBe('Install · Docs');
    expect((await head({}, [root, docs])).title).toBe('Docs · Acme');
    expect((await head({ title: { absolute: 'Only this' } }, [root, docs])).title).toBe('Only this');
  });
  it('the shared title follows it', async () => {
    expect((await head({ title: 'Prices' }, [root])).openGraph?.title).toBe('Prices · Acme');
  });
});

describe('crawler rules', () => {
  it('typed rules become the text of the tag', async () => {
    expect((await head({ robots: { index: false, follow: true, maxImagePreview: 'large', maxSnippet: -1, unavailableAfter: '2027-01-01' } })).robots)
      .toBe('noindex, follow, max-snippet:-1, max-image-preview:large, unavailable_after:2027-01-01');
    expect((await head({ robots: 'noindex' })).robots).toBe('noindex');
    // @ts-expect-error an unknown rule is refused
    expect((await head({ robots: { noindexx: true } })).robots).toBeUndefined();
  });
});

describe('addresses', () => {
  it('languages and other formats become absolute alternate links', async () => {
    const tags = renderMetadataHeadTags(await head({ alternates: { languages: { en: '/en/a', 'x-default': '/a' }, types: { 'application/rss+xml': '/rss.xml' } } }));
    expect(tags).toContain('<link rel="alternate" hreflang="en" href="https://acme.test/en/a" />');
    expect(tags).toContain('<link rel="alternate" hreflang="x-default" href="https://acme.test/a" />');
    expect(tags).toContain('<link rel="alternate" type="application/rss+xml" href="https://acme.test/rss.xml" />');
  });
  it("a layout's canonical address is not given to every page below it", async () => {
    const layout: HeadMetadata = { alternates: { canonical: '/', languages: { fr: '/fr' }, types: { 'application/rss+xml': '/rss.xml' } }, openGraph: { url: 'https://acme.test' } };
    const page = await head({ title: 'Post' }, [layout]);
    expect(page.alternates).toEqual({ canonical: undefined, languages: undefined, types: { 'application/rss+xml': 'https://acme.test/rss.xml' } });
    expect(page.openGraph?.url).toBeUndefined();
    const home = await head({}, [layout], { route: { pattern: '/' }, siteUrl: 'https://acme.test' });
    expect(home.alternates?.canonical).toBe('https://acme.test/');
    expect((await head({ alternates: { canonical: '/blog/original' } }, [layout])).alternates?.canonical).toBe('https://acme.test/blog/original');
  });
});

describe('the rest of the head', () => {
  it('sends the whole Open Graph set, details after each image', async () => {
    const tags = renderMetadataHeadTags(await head({
      title: 'T',
      openGraph: {
        type: 'article', locale: 'en_GB', alternateLocales: ['fr_FR'], siteName: 'Acme',
        images: [{ url: '/a.png', width: 1200, height: 630, alt: 'A "cat"', type: 'image/png' }, '/b.png'],
        videos: [{ url: '/v.mp4', type: 'video/mp4' }], audio: ['/s.mp3'],
        article: { publishedTime: '2026-01-01', authors: ['Ada'], section: 'News', tags: ['a', 'b'] },
      },
      twitter: { images: [{ url: '/t.png', alt: 'tw' }] },
      authors: ['Ada'], manifest: '/site.webmanifest', verification: { google: 'g', bing: 'b' },
    }));
    expect(tags.split('\n  ')).toEqual([
      '<title>T</title>',
      '<meta name="author" content="Ada" />',
      '<meta property="og:title" content="T" />',
      '<meta property="og:type" content="article" />',
      '<meta property="og:site_name" content="Acme" />',
      '<meta property="og:locale" content="en_GB" />',
      '<meta property="og:locale:alternate" content="fr_FR" />',
      '<meta property="og:image" content="https://acme.test/a.png" />',
      '<meta property="og:image:type" content="image/png" />',
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta property="og:image:alt" content="A &quot;cat&quot;" />',
      '<meta property="og:image" content="https://acme.test/b.png" />',
      '<meta property="og:video" content="https://acme.test/v.mp4" />',
      '<meta property="og:video:type" content="video/mp4" />',
      '<meta property="og:audio" content="https://acme.test/s.mp3" />',
      '<meta property="article:published_time" content="2026-01-01" />',
      '<meta property="article:author" content="Ada" />',
      '<meta property="article:section" content="News" />',
      '<meta property="article:tag" content="a" />',
      '<meta property="article:tag" content="b" />',
      '<meta name="twitter:card" content="summary_large_image" />',
      '<meta name="twitter:title" content="T" />',
      '<meta name="twitter:image" content="https://acme.test/t.png" />',
      '<meta name="twitter:image:alt" content="tw" />',
      '<link rel="manifest" href="/site.webmanifest" />',
      '<meta name="google-site-verification" content="g" />',
      '<meta name="msvalidate.01" content="b" />',
    ]);
  });

  it("a layout's structured data stays when a page adds its own; the same @id is one entry", async () => {
    const org = { '@type': 'Organization', '@id': '#org', name: 'Acme' };
    const m = await head({ structuredData: [{ '@type': 'Article', headline: 'H' }, { '@id': '#org', url: 'https://acme.test' }] }, [{ structuredData: org }]);
    expect(m.structuredData).toEqual([{ ...org, url: 'https://acme.test' }, { '@type': 'Article', headline: 'H' }]);
    expect(renderMetadataHeadTags(m)).toContain('{"@context":"https://schema.org","@type":"Article","headline":"H"}');
  });
});
