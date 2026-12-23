/** What a page or layout may export as `metadata`, or return from `generateMetadata()`. */

export interface HeadMetadata {
  /**
   * The page's title. In a layout, `{ template: '%s · Acme', default: 'Acme' }`
   * frames the titles of the pages below it; a page leaves the frame with
   * `{ absolute: 'Its own title' }`.
   */
  title?: string | TitleTemplate;
  description?: string;
  keywords?: string[];
  authors?: string | string[];
  openGraph?: OpenGraph;
  twitter?: {
    card?: string;
    title?: string;
    description?: string;
    images?: Array<string | ShareImage>;
    site?: string;
    creator?: string;
  };
  /** Rules for crawlers: `{ index: false }`, or the text of the tag. */
  robots?: string | RobotsRules;
  themeColor?: string;
  alternates?: {
    canonical?: string;
    /** The same page in other languages: `{ en: '/en/a', fr: '/fr/a', 'x-default': '/a' }`. */
    languages?: Record<string, string>;
    /** The same content in other formats, by MIME type: `{ 'application/rss+xml': '/rss.xml' }`. */
    types?: Record<string, string>;
  };
  icons?: { icon?: string; apple?: string; favicon?: string };
  /** Address of the web app manifest. */
  manifest?: string;
  /** Proof of ownership for search engines and networks. */
  verification?: { google?: string; bing?: string; yandex?: string; pinterest?: string; facebook?: string };
  structuredData?: Record<string, unknown> | Record<string, unknown>[];
  other?: Record<string, string>;
  /** When the page's content last changed (ISO date): the sitemap's `lastmod`. */
  lastModified?: string;
}

/** Metadata after the layouts, the title template and the crawler rules are applied. */
export type ResolvedHeadMetadata = Omit<HeadMetadata, 'title' | 'robots'> & { title?: string; robots?: string };

export interface TitleTemplate {
  /** `%s` is the title of the page below. */
  template?: string;
  /** For pages without a title. */
  default?: string;
  /** This title, whatever template is above. */
  absolute?: string;
}

export interface ShareImage {
  url: string;
  width?: number;
  height?: number;
  alt?: string;
  /** MIME type, e.g. `image/png`. */
  type?: string;
}

export interface ShareMedia {
  url: string;
  width?: number;
  height?: number;
  type?: string;
}

export interface OpenGraph {
  title?: string;
  description?: string;
  images?: Array<string | ShareImage>;
  videos?: Array<string | ShareMedia>;
  audio?: Array<string | ShareMedia>;
  url?: string;
  type?: string;
  siteName?: string;
  /** e.g. `en_GB`. */
  locale?: string;
  alternateLocales?: string[];
  /** For `type: 'article'`. */
  article?: { publishedTime?: string; modifiedTime?: string; expirationTime?: string; authors?: string[]; section?: string; tags?: string[] };
}

export interface RobotsRules {
  index?: boolean;
  follow?: boolean;
  noarchive?: boolean;
  nosnippet?: boolean;
  noimageindex?: boolean;
  notranslate?: boolean;
  /** Characters of text a result may show; -1 is no limit. */
  maxSnippet?: number;
  maxImagePreview?: 'none' | 'standard' | 'large';
  /** Seconds of video a result may play; -1 is no limit. */
  maxVideoPreview?: number;
  /** Stop listing the page after this moment (ISO date). */
  unavailableAfter?: string;
}

/** The text of a robots meta tag. */
export function robotsContent(robots: string | RobotsRules | undefined): string | undefined {
  if (robots === undefined || typeof robots === 'string') return robots || undefined;
  const rules: string[] = [];
  if (robots.index !== undefined) rules.push(robots.index ? 'index' : 'noindex');
  if (robots.follow !== undefined) rules.push(robots.follow ? 'follow' : 'nofollow');
  for (const flag of ['noarchive', 'nosnippet', 'noimageindex', 'notranslate'] as const) if (robots[flag]) rules.push(flag);
  if (robots.maxSnippet !== undefined) rules.push(`max-snippet:${robots.maxSnippet}`);
  if (robots.maxImagePreview) rules.push(`max-image-preview:${robots.maxImagePreview}`);
  if (robots.maxVideoPreview !== undefined) rules.push(`max-video-preview:${robots.maxVideoPreview}`);
  if (robots.unavailableAfter) rules.push(`unavailable_after:${robots.unavailableAfter}`);
  return rules.length > 0 ? rules.join(', ') : undefined;
}

/** A title as text, under the template of the layouts above it. */
export function titleText(title: string | TitleTemplate | undefined, template?: string): string | undefined {
  if (title === undefined) return undefined;
  if (typeof title === 'object' && title !== null && title.absolute !== undefined) return title.absolute;
  const text = typeof title === 'string' ? title : title?.default;
  // A function, so `$&` in a title is not read as a replacement pattern.
  return text !== undefined && template !== undefined ? template.replace('%s', () => text) : text;
}

/** JSON-LD of a layout and of a page together; entries with the same `@id` become one, the page's fields winning. */
export function mergeStructuredData(
  base: HeadMetadata['structuredData'],
  own: HeadMetadata['structuredData'],
): HeadMetadata['structuredData'] {
  if (!base || !own) return own ?? base;
  const out: Record<string, unknown>[] = [];
  const byId = new Map<unknown, number>();
  for (const item of [base, own].flat()) {
    const id = item['@id'];
    const at = id === undefined ? undefined : byId.get(id);
    if (at !== undefined) out[at] = { ...out[at], ...item };
    else {
      if (id !== undefined) byId.set(id, out.length);
      out.push(item);
    }
  }
  return out;
}
