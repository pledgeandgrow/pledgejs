/**
 * Head tags and metadata rendering for renderer adapters (pledgestack-renderer-react
 * re-exports these under its older names; pledgestack-html uses them directly).
 * Named apart from pledgestack-core's own `renderHeadTags`/`mergeMetadata` so the
 * `pledgestack` package can re-export both modules without ambiguity.
 */

import type { ResolvedRoute, Viewport } from './types';
import type { HeadMetadata } from './renderer';
import { escapeJsonForScript } from './render-security';
import { escapeHtml } from './escape';
import { isControlFlowError } from './control-flow';

export function renderMetadataHeadTags(metadata: HeadMetadata, route: ResolvedRoute): string {
  const tags: string[] = [];
  const title = metadata.title ?? route.metadata?.title ?? 'PledgeStack App';
  tags.push(`<title>${escapeHtml(title)}</title>`);

  if (metadata.description) {
    tags.push(`<meta name="description" content="${escapeHtml(metadata.description)}" />`);
  }
  if (metadata.keywords && metadata.keywords.length > 0) {
    tags.push(`<meta name="keywords" content="${escapeHtml(metadata.keywords.join(', '))}" />`);
  }
  if (metadata.robots) {
    tags.push(`<meta name="robots" content="${escapeHtml(metadata.robots)}" />`);
  }
  if (metadata.themeColor) {
    tags.push(`<meta name="theme-color" content="${escapeHtml(metadata.themeColor)}" />`);
  }

  // Open Graph
  if (metadata.openGraph) {
    const og = metadata.openGraph;
    if (og.title) tags.push(`<meta property="og:title" content="${escapeHtml(og.title)}" />`);
    if (og.description) tags.push(`<meta property="og:description" content="${escapeHtml(og.description)}" />`);
    if (og.url) tags.push(`<meta property="og:url" content="${escapeHtml(og.url)}" />`);
    if (og.type) tags.push(`<meta property="og:type" content="${escapeHtml(og.type)}" />`);
    if (og.siteName) tags.push(`<meta property="og:site_name" content="${escapeHtml(og.siteName)}" />`);
    if (og.images) {
      for (const img of og.images) {
        tags.push(`<meta property="og:image" content="${escapeHtml(img)}" />`);
      }
    }
  }

  // Twitter Card
  if (metadata.twitter) {
    const tw = metadata.twitter;
    if (tw.card) tags.push(`<meta name="twitter:card" content="${escapeHtml(tw.card)}" />`);
    if (tw.title) tags.push(`<meta name="twitter:title" content="${escapeHtml(tw.title)}" />`);
    if (tw.description) tags.push(`<meta name="twitter:description" content="${escapeHtml(tw.description)}" />`);
    if (tw.site) tags.push(`<meta name="twitter:site" content="${escapeHtml(tw.site)}" />`);
    if (tw.creator) tags.push(`<meta name="twitter:creator" content="${escapeHtml(tw.creator)}" />`);
    if (tw.images) {
      for (const img of tw.images) {
        tags.push(`<meta name="twitter:image" content="${escapeHtml(img)}" />`);
      }
    }
  }

  // Canonical URL
  if (metadata.alternates?.canonical) {
    tags.push(`<link rel="canonical" href="${escapeHtml(metadata.alternates.canonical)}" />`);
  }

  // Icons
  if (metadata.icons) {
    if (metadata.icons.favicon) tags.push(`<link rel="icon" href="${escapeHtml(metadata.icons.favicon)}" />`);
    if (metadata.icons.apple) tags.push(`<link rel="apple-touch-icon" href="${escapeHtml(metadata.icons.apple)}" />`);
    if (metadata.icons.icon) tags.push(`<link rel="icon" href="${escapeHtml(metadata.icons.icon)}" />`);
  }

  // Structured data (JSON-LD)
  if (metadata.structuredData) {
    const items = Array.isArray(metadata.structuredData) ? metadata.structuredData : [metadata.structuredData];
    for (const item of items) {
      tags.push(`<script type="application/ld+json">${escapeJsonForScript(JSON.stringify(item))}</script>`);
    }
  }

  // Other meta tags
  if (metadata.other) {
    for (const [name, content] of Object.entries(metadata.other)) {
      tags.push(`<meta name="${escapeHtml(name)}" content="${escapeHtml(content)}" />`);
    }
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

export function mergeHeadMetadata(base: HeadMetadata, override: HeadMetadata): HeadMetadata {
  return {
    title: override.title ?? base.title,
    description: override.description ?? base.description,
    keywords: override.keywords ?? base.keywords,
    openGraph: { ...base.openGraph, ...override.openGraph },
    twitter: { ...base.twitter, ...override.twitter },
    robots: override.robots ?? base.robots,
    themeColor: override.themeColor ?? base.themeColor,
    alternates: { ...base.alternates, ...override.alternates },
    icons: { ...base.icons, ...override.icons },
    structuredData: override.structuredData ?? base.structuredData,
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
 * - one theme colour: the viewport's wins over the metadata's.
 */
export function finishHeadMetadata(
  metadata: HeadMetadata,
  viewport: Viewport | undefined,
  params: Record<string, string>,
  site: { route?: ResolvedRoute; siteUrl?: string } = {},
): HeadMetadata {
  const { route, siteUrl } = site;
  const base = route ? routePath(route.pattern, params).replace(/\/$/, '') : '';
  const images = (own: string[] | undefined, file: string | undefined, name: string): string[] | undefined => {
    const all = [...(file ? [`${base}/${name}`] : []), ...(own ?? [])].map((url) => absoluteUrl(url, siteUrl));
    return all.length > 0 ? [...new Set(all)] : undefined;
  };

  const og = { ...metadata.openGraph };
  og.title ??= metadata.title;
  og.description ??= metadata.description;
  og.images = images(og.images, route?.opengraphImageFilePath, 'opengraph-image');
  if (og.url) og.url = absoluteUrl(og.url, siteUrl);

  const twitter = { ...metadata.twitter };
  twitter.images = images(twitter.images, route?.twitterImageFilePath, 'twitter-image');
  if (Object.values(twitter).some((v) => v !== undefined)) {
    twitter.title ??= og.title;
    twitter.description ??= og.description;
  }
  // Without a card type X shows a link with an image as plain text.
  if (og.images || twitter.images) twitter.card ??= 'summary_large_image';

  const canonical = metadata.alternates?.canonical;
  return {
    ...metadata,
    openGraph: og,
    twitter,
    ...(canonical ? { alternates: { ...metadata.alternates, canonical: absoluteUrl(canonical, siteUrl) } } : {}),
    ...(viewport?.themeColor ? { themeColor: undefined } : {}),
  };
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
): Promise<{ metadata: HeadMetadata; viewport: Viewport | undefined }> {
  let metadata: HeadMetadata = {};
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
    if (own) metadata = dropInheritedSocialText(merge(metadata, own), own);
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
  return { metadata: finishHeadMetadata(metadata, viewport, params, site), viewport };
}
