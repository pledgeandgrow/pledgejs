/**
 * Head tags and metadata rendering for renderer adapters (pledgestack-renderer-react
 * re-exports these under its older names; pledgestack-html uses them directly).
 * Named apart from pledgestack-core's own `renderHeadTags`/`mergeMetadata` so the
 * `pledgestack` package can re-export both modules without ambiguity.
 */

import type { ResolvedRoute, Viewport } from './types';
import { mergeStructuredData, robotsContent, titleText, type HeadMetadata, type ResolvedHeadMetadata, type ShareImage } from './metadata';
import { escapeJsonForScript } from './render-security';
import { escapeHtml } from './escape';
import { isControlFlowError } from './control-flow';

export function renderMetadataHeadTags(metadata: HeadMetadata, route?: ResolvedRoute): string {
  const tags: string[] = [];
  const add = (attr: 'name' | 'property', key: string, value: string | number | undefined): void => {
    if (value !== undefined && value !== '') tags.push(`<meta ${attr}="${key}" content="${escapeHtml(String(value))}" />`);
  };
  const link = (rel: string, href: string | undefined, extra = ''): void => {
    if (href) tags.push(`<link rel="${rel}"${extra} href="${escapeHtml(href)}" />`);
  };
  const title = titleText(metadata.title) ?? route?.metadata?.title ?? 'PledgeStack App';
  tags.push(`<title>${escapeHtml(title)}</title>`);

  add('name', 'description', metadata.description);
  add('name', 'keywords', metadata.keywords?.join(', '));
  for (const author of [metadata.authors ?? []].flat()) add('name', 'author', author);
  add('name', 'robots', robotsContent(metadata.robots));
  add('name', 'theme-color', metadata.themeColor);

  // Open Graph
  const og = metadata.openGraph;
  if (og) {
    add('property', 'og:title', og.title);
    add('property', 'og:description', og.description);
    add('property', 'og:url', og.url);
    add('property', 'og:type', og.type);
    add('property', 'og:site_name', og.siteName);
    add('property', 'og:locale', og.locale);
    for (const locale of og.alternateLocales ?? []) add('property', 'og:locale:alternate', locale);
    for (const [kind, list] of [['image', og.images], ['video', og.videos], ['audio', og.audio]] as const) {
      for (const entry of list ?? []) {
        // The details of an image must follow its address.
        const media: ShareImage = typeof entry === 'string' ? { url: entry } : entry;
        add('property', `og:${kind}`, media.url);
        add('property', `og:${kind}:type`, media.type);
        add('property', `og:${kind}:width`, media.width);
        add('property', `og:${kind}:height`, media.height);
        add('property', `og:${kind}:alt`, media.alt);
      }
    }
    if (og.article) {
      add('property', 'article:published_time', og.article.publishedTime);
      add('property', 'article:modified_time', og.article.modifiedTime);
      add('property', 'article:expiration_time', og.article.expirationTime);
      for (const author of og.article.authors ?? []) add('property', 'article:author', author);
      add('property', 'article:section', og.article.section);
      for (const tag of og.article.tags ?? []) add('property', 'article:tag', tag);
    }
  }

  // Twitter Card
  const tw = metadata.twitter;
  if (tw) {
    add('name', 'twitter:card', tw.card);
    add('name', 'twitter:title', tw.title);
    add('name', 'twitter:description', tw.description);
    add('name', 'twitter:site', tw.site);
    add('name', 'twitter:creator', tw.creator);
    for (const image of tw.images ?? []) {
      add('name', 'twitter:image', typeof image === 'string' ? image : image.url);
      if (typeof image !== 'string') add('name', 'twitter:image:alt', image.alt);
    }
  }

  // The same page elsewhere
  link('canonical', metadata.alternates?.canonical);
  for (const [lang, href] of Object.entries(metadata.alternates?.languages ?? {})) link('alternate', href, ` hreflang="${escapeHtml(lang)}"`);
  for (const [type, href] of Object.entries(metadata.alternates?.types ?? {})) link('alternate', href, ` type="${escapeHtml(type)}"`);

  // Icons
  link('icon', metadata.icons?.favicon);
  link('apple-touch-icon', metadata.icons?.apple);
  link('icon', metadata.icons?.icon);
  link('manifest', metadata.manifest);

  const proof = metadata.verification;
  add('name', 'google-site-verification', proof?.google);
  add('name', 'msvalidate.01', proof?.bing);
  add('name', 'yandex-verification', proof?.yandex);
  add('name', 'p:domain_verify', proof?.pinterest);
  add('name', 'facebook-domain-verification', proof?.facebook);

  // Structured data (JSON-LD)
  for (const item of [metadata.structuredData ?? []].flat()) {
    tags.push(`<script type="application/ld+json">${escapeJsonForScript(JSON.stringify({ '@context': 'https://schema.org', ...item }))}</script>`);
  }

  // Other meta tags
  for (const [name, content] of Object.entries(metadata.other ?? {})) {
    tags.push(`<meta name="${escapeHtml(name)}" content="${escapeHtml(content)}" />`);
  }

  return tags.join('\n  ');
}

export function renderViewportMetaTags(viewport: Viewport | undefined): string {
  if (!viewport) return '';
  const tags: string[] = [];
  const parts: string[] = [];
  if (viewport.width !== undefined) parts.push(`width=${viewport.width}`);
  if (viewport.initialScale !== undefined) parts.push(`initial-scale=${viewport.initialScale}`);
  if (viewport.maximumScale !== undefined) parts.push(`maximum-scale=${viewport.maximumScale}`);
  if (viewport.userScalable !== undefined) parts.push(`user-scalable=${viewport.userScalable ? 'yes' : 'no'}`);
  if (viewport.viewportFit) parts.push(`viewport-fit=${viewport.viewportFit}`);
  if (parts.length > 0) tags.push(`<meta name="viewport" content="${parts.join(', ')}" />`);
  if (viewport.themeColor) tags.push(`<meta name="theme-color" content="${escapeHtml(viewport.themeColor)}" />`);
  if (viewport.colorScheme) tags.push(`<meta name="color-scheme" content="${escapeHtml(viewport.colorScheme)}" />`);
  return tags.join('\n  ');
}

/** A layout's metadata with a page's on top. Structured data adds up; everything else, the page's wins. */
export function mergeHeadMetadata(base: HeadMetadata, override: HeadMetadata): HeadMetadata {
  return {
    title: override.title ?? base.title,
    description: override.description ?? base.description,
    keywords: override.keywords ?? base.keywords,
    authors: override.authors ?? base.authors,
    openGraph: { ...base.openGraph, ...override.openGraph },
    twitter: { ...base.twitter, ...override.twitter },
    robots: override.robots ?? base.robots,
    themeColor: override.themeColor ?? base.themeColor,
    alternates: { ...base.alternates, ...override.alternates },
    icons: { ...base.icons, ...override.icons },
    manifest: override.manifest ?? base.manifest,
    verification: { ...base.verification, ...override.verification },
    structuredData: mergeStructuredData(base.structuredData, override.structuredData),
    other: { ...base.other, ...override.other },
    lastModified: override.lastModified ?? base.lastModified,
  };
}

/**
 * A page that sets its own title but no `og:title` must not be shared under
 * its layout's: the inherited social text is dropped, and
 * `finishHeadMetadata` fills it in from the page's own.
 */
function dropInheritedSocialText(merged: HeadMetadata, own: HeadMetadata): HeadMetadata {
  const out = { ...merged };
  for (const key of ['title', 'description'] as const) {
    if (own[key] === undefined) continue;
    if (out.openGraph?.[key] !== undefined && own.openGraph?.[key] === undefined) out.openGraph = { ...out.openGraph, [key]: undefined };
    if (out.twitter?.[key] !== undefined && own.twitter?.[key] === undefined) out.twitter = { ...out.twitter, [key]: undefined };
  }
  return out;
}

/**
 * The address of a route with its params filled in: `/blog/:slug` and
 * `{ slug: 'a b' }` give `/blog/a%20b`. A catch-all keeps its slashes.
 */
export function routePath(pattern: string, params: Record<string, string> = {}): string {
  const segments: string[] = [];
  for (const segment of pattern.split('/').filter(Boolean)) {
    const marker = segment[0];
    if (marker !== ':' && marker !== '*') {
      segments.push(segment);
      continue;
    }
    const value = String(params[segment.slice(1)] ?? '');
    const parts = marker === '*' ? value.split('/').filter(Boolean) : [value];
    segments.push(...parts.map(encodeURIComponent));
  }
  return `/${segments.join('/')}`;
}

/** `path` on `siteUrl`; unchanged when there is no site URL or it is already absolute. */
export function absoluteUrl(path: string, siteUrl: string | undefined): string {
  if (!siteUrl) return path;
  try {
    return new URL(path, siteUrl).href;
  } catch {
    return path;
  }
}

/**
 * The last step for every page's metadata, whichever way it renders:
 * - images from `opengraph-image.tsx` / `twitter-image.tsx`, at the page's
 *   real address and before images inherited from a layout;
 * - `og:` and `twitter:` text from the page's title and description, unless set;
 * - absolute URLs (crawlers ignore relative ones), when `siteUrl` is known;
 * - no canonical address, `og:url` or language list that a layout set for
 *   another page: it would tell search engines to drop this one;
 * - one theme colour: the viewport's wins over the metadata's.
 */
export function finishHeadMetadata(
  metadata: HeadMetadata,
  viewport: Viewport | undefined,
  params: Record<string, string>,
  site: { route?: ResolvedRoute; siteUrl?: string } = {},
): ResolvedHeadMetadata {
  const { route, siteUrl } = site;
  const base = route ? routePath(route.pattern, params).replace(/\/$/, '') : '';
  type Media = string | ShareImage;
  const urlOf = (media: Media): string => (typeof media === 'string' ? media : media.url);
  const absolute = <T extends string | { url: string }>(media: T): T =>
    (typeof media === 'string' ? absoluteUrl(media, siteUrl) : { ...(media as { url: string }), url: absoluteUrl(media.url, siteUrl) }) as T;
  const images = (own: Media[] | undefined, file: string | undefined, name: string): Media[] | undefined => {
    const all = [...(file ? [`${base}/${name}`] : []), ...(own ?? [])].map(absolute);
    return all.length > 0 ? all.filter((m, i) => all.findIndex((n) => urlOf(n) === urlOf(m)) === i) : undefined;
  };

  const title = titleText(metadata.title);
  const og = { ...metadata.openGraph };
  og.title ??= title;
  og.description ??= metadata.description;
  og.images = images(og.images, route?.opengraphImageFilePath, 'opengraph-image');
  if (og.videos) og.videos = og.videos.map(absolute);
  if (og.audio) og.audio = og.audio.map(absolute);
  if (og.url) og.url = absoluteUrl(og.url, siteUrl);

  const twitter = { ...metadata.twitter };
  twitter.images = images(twitter.images, route?.twitterImageFilePath, 'twitter-image');
  if (Object.values(twitter).some((v) => v !== undefined)) {
    twitter.title ??= og.title;
    twitter.description ??= og.description;
  }
  // Without a card type X shows a link with an image as plain text.
  if (og.images || twitter.images) twitter.card ??= 'summary_large_image';

  const { canonical, languages, types } = metadata.alternates ?? {};
  const absoluteAll = (list: Record<string, string>) => Object.fromEntries(Object.entries(list).map(([key, url]) => [key, absoluteUrl(url, siteUrl)]));
  return {
    ...metadata,
    title,
    robots: robotsContent(metadata.robots),
    openGraph: og,
    twitter,
    ...(metadata.alternates ? {
      alternates: {
        ...metadata.alternates,
        ...(canonical ? { canonical: absoluteUrl(canonical, siteUrl) } : {}),
        ...(languages ? { languages: absoluteAll(languages) } : {}),
        ...(types ? { types: absoluteAll(types) } : {}),
      },
    } : {}),
    ...(viewport?.themeColor ? { themeColor: undefined } : {}),
  };
}

/**
 * Drops what a layout says about the address of one page (often its home
 * page) when another page inherits it: every page of the site would name the
 * home page as the original, and search engines would list only that.
 */
function dropForeignAddresses(merged: HeadMetadata, own: HeadMetadata | undefined, params: Record<string, string>, site: { route?: ResolvedRoute; siteUrl?: string } | undefined): HeadMetadata {
  if (!site?.route) return merged;
  const trim = (url: string) => absoluteUrl(url, site.siteUrl).replace(/\/+$/, '');
  const here = trim(routePath(site.route.pattern, params));
  const out = { ...merged };
  if (merged.openGraph?.url && !own?.openGraph?.url && trim(merged.openGraph.url) !== here) out.openGraph = { ...merged.openGraph, url: undefined };
  const { canonical, languages } = merged.alternates ?? {};
  if (canonical && !own?.alternates?.canonical && trim(canonical) !== here) out.alternates = { ...out.alternates, canonical: undefined };
  if (languages && !own?.alternates?.languages && !Object.values(languages).some((url) => trim(url) === here)) out.alternates = { ...out.alternates, languages: undefined };
  return out;
}

/** What a page or layout module may export for the document head. */
export interface HeadSourceModule {
  metadata?: unknown;
  generateMetadata?: (params: Record<string, string>) => unknown;
  viewport?: Viewport;
  generateViewport?: () => Viewport | Promise<Viewport>;
}

/**
 * The metadata and viewport of a page: every layout from the root down, then
 * the page, each overriding the one before. Every render path (buffered,
 * streamed, prerendered) goes through here, so none can forget the layouts.
 * A `generate*` function that throws falls back to the static export.
 */
export async function resolveRouteHead(
  page: unknown,
  /** Layout modules, root first; missing ones are skipped. */
  layouts: readonly unknown[],
  params: Record<string, string>,
  merge: (base: HeadMetadata, override: HeadMetadata) => HeadMetadata = mergeHeadMetadata,
  /** The route and site address: with them, social images and absolute URLs are filled in. */
  site?: { route?: ResolvedRoute; siteUrl?: string },
): Promise<{ metadata: ResolvedHeadMetadata; viewport: Viewport | undefined }> {
  let metadata: HeadMetadata = {};
  let template: string | undefined;
  let pageOwn: HeadMetadata | undefined;
  let viewport: Viewport | undefined;
  for (const entry of [...layouts, page]) {
    if (!entry) continue;
    const mod = entry as HeadSourceModule;
    let own = mod.metadata as HeadMetadata | undefined;
    if (mod.generateMetadata) {
      try {
        own = (await mod.generateMetadata(params)) as HeadMetadata;
      } catch (err) {
        // redirect() and notFound() are answers, not failures.
        if (isControlFlowError(err)) throw err;
        console.warn('[pledgestack] generateMetadata() failed, using static metadata:', err);
      }
    }
    if (own) {
      const title: string | undefined = titleText(own.title, template);
      // A template is for the entries below the one that sets it.
      if (typeof own.title === 'object' && own.title !== null) template = own.title.template;
      own = { ...(own as HeadMetadata), title };
      if (entry === page) pageOwn = own;
      metadata = dropInheritedSocialText(merge(metadata, own), own);
    }
    let view = mod.viewport;
    if (mod.generateViewport) {
      try {
        view = await mod.generateViewport();
      } catch (err) {
        console.warn('[pledgestack] generateViewport() failed, using static viewport:', err);
      }
    }
    if (view) viewport = { ...viewport, ...view };
  }
  return { metadata: finishHeadMetadata(dropForeignAddresses(metadata, pageOwn, params, site), viewport, params, site), viewport };
}
