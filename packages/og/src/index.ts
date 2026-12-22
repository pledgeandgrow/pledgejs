import type { CSSProperties } from 'react';
import { escapeHtml, serializeOgElement } from 'pledgestack-shared';

/**
 * OpenGraph image generation for PledgeStack.
 *
 * Converts a JSX tree to SVG with a built-in flexbox layout (server side), then rasterizes to PNG.
 * Rasterization uses `sharp`, an optional dependency of `pledgestack`.
 *
 * Usage in an API route:
 * ```typescript
 * // app/api/og/route.ts
 * import { ImageResponse } from 'pledgestack-og';
 *
 * export async function GET(request: Request) {
 *   const { searchParams } = new URL(request.url);
 *   const title = searchParams.get('title') ?? 'PledgeStack';
 *
 *   return new ImageResponse(
 *     <div style={{ display: 'flex', fontSize: 60 }}>
 *       {title}
 *     </div>,
 *     { width: 1200, height: 630 }
 *   );
 * }
 * ```
 */

export interface ImageResponseOptions {
  /** Image width in pixels (default: 1200) */
  width?: number;
  /** Image height in pixels (default: 630) */
  height?: number;
  /** Cache TTL in seconds (default: 86400 — 1 day) */
  cacheTtl?: number;
  /** HTTP status code (default: 200) */
  status?: number;
  /** Additional HTTP headers */
  headers?: Record<string, string>;
  /** Fonts to use (array of { name, data, weight, style }) */
  fonts?: OGFont[];
}

export interface OGFont {
  name: string;
  data: ArrayBuffer;
  weight?: number;
  style?: 'normal' | 'italic';
}

/**
 * Response class for OG image generation.
 *
 * IMPORTANT: the constructor only SERIALIZES the element tree; the body it
 * carries is JSON, not PNG bytes, and is marked `X-Pledge-OG: true` /
 * `X-Pledge-OG-Rendered: false`. The PledgeStack server (`maybeRenderOgResponse`
 * in pledgestack-server) intercepts such responses, lays the tree out
 * (a flexbox subset: see the README for supported CSS), and rasterizes it to a
 * real PNG with `sharp`. If it is not installed the server answers 501 with an actionable
 * message instead of returning fake image bytes. If you consume an
 * ImageResponse outside the PledgeStack server (e.g. a unit test), check
 * `X-Pledge-OG-Rendered` rather than assuming PNG bytes.
 */
export class ImageResponse extends Response {
  constructor(
    element: unknown,
    options: ImageResponseOptions = {},
  ) {
    const width = options.width ?? 1200;
    const height = options.height ?? 630;
    const cacheTtl = options.cacheTtl ?? 86400;

    // Serialize the JSX element for PledgePack's OG renderer
    const serialized = JSON.stringify({
      element: serializeOgElement(element),
      width,
      height,
      fonts: options.fonts?.map((f) => ({
        name: f.name,
        weight: f.weight ?? 400,
        style: f.style ?? 'normal',
      })),
    });

    const headers: Record<string, string> = {
      'Content-Type': 'image/png',
      // Prevent content-sniffing: the body is serialized JSON (not PNG) until
      // PledgePack's renderer swaps it. Without nosniff, browsers may
      // content-sniff the JSON as HTML, enabling XSS if user-controlled data
      // is in the element tree.
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': `public, max-age=${cacheTtl}, s-maxage=${cacheTtl}, stale-while-revalidate=${cacheTtl * 7}`,
      'X-Pledge-OG': 'true',
      // Marks the body as un-rendered serialized JSX; the render pipeline sets
      // this to 'true' (and swaps in the PNG bytes) once it processes the response.
      'X-Pledge-OG-Rendered': 'false',
      'X-Pledge-OG-Width': String(width),
      'X-Pledge-OG-Height': String(height),
      ...options.headers,
    };

    // In production, PledgePack intercepts this and renders the PNG.
    // In dev, the body is the serialized JSX for the dev server to render.
    super(serialized, {
      status: options.status ?? 200,
      headers,
    });
  }
}

/**
 * Helper to generate OG meta tags for a page.
 */
export function ogMetaTags(options: {
  title: string;
  description?: string;
  url?: string;
  image?: string;
  siteName?: string;
  twitterCard?: 'summary' | 'summary_large_image';
}): string[] {
  const tags: string[] = [
    `<meta property="og:title" content="${escapeHtml(options.title)}">`,
    `<meta property="og:type" content="website">`,
  ];

  if (options.description) {
    tags.push(`<meta property="og:description" content="${escapeHtml(options.description)}">`);
  }
  if (options.url) {
    tags.push(`<meta property="og:url" content="${escapeHtml(options.url)}">`);
  }
  if (options.image) {
    tags.push(`<meta property="og:image" content="${escapeHtml(options.image)}">`);
    tags.push(`<meta property="og:image:width" content="1200">`);
    tags.push(`<meta property="og:image:height" content="630">`);
  }
  if (options.siteName) {
    tags.push(`<meta property="og:site_name" content="${escapeHtml(options.siteName)}">`);
  }

  // Twitter Card
  tags.push(`<meta name="twitter:card" content="${options.twitterCard ?? 'summary_large_image'}">`);
  tags.push(`<meta name="twitter:title" content="${escapeHtml(options.title)}">`);
  if (options.description) {
    tags.push(`<meta name="twitter:description" content="${escapeHtml(options.description)}">`);
  }
  if (options.image) {
    tags.push(`<meta name="twitter:image" content="${escapeHtml(options.image)}">`);
  }

  return tags;
}

export type { CSSProperties };
