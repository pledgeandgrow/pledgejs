/**
 * OpenGraph image generation route handler.
 *
 * Intercepts requests for /opengraph-image or /<path>/opengraph-image
 * (and /twitter-image or /<path>/twitter-image).
 *
 * If the matched route has an opengraph-image.tsx (or twitter-image.tsx)
 * file, its default export is called with { params }. It returns JSX (laid
 * out with the same engine as `ImageResponse`: a flexbox subset) or an
 * `ImageResponse`, and the answer is a PNG. A `size` export
 * (`{ width, height }`) changes the default 1200 by 630.
 */

import type { PledgeConfig, PledgeResponse, ResolvedRoute } from 'pledgestack-shared';
import type { PageModule } from 'pledgestack-core';
import { compilePattern } from 'pledgestack-core';
import { canonicalPath, serializeOgElement, sha256Hex } from 'pledgestack-shared';
import { IMAGE_BUSY, imageCache } from './image-cache';
import { maybeRenderOgResponse, ogElementToSvg, rasterizeSvgToPng } from './og-response';
import type { ModuleLoader } from './module-loader';

/**
 * Attempts to serve an OG image or Twitter image for a request.
 * Returns a PledgeResponse if the request was handled, or null if not.
 */
export async function tryServeOgImage(
  pathname: string,
  _config: PledgeConfig,
  routes: ResolvedRoute[],
  moduleLoader: ModuleLoader,
): Promise<PledgeResponse | null> {
  // Check if the pathname ends with /opengraph-image or /twitter-image
  const isOgImage = pathname === '/opengraph-image' || pathname.endsWith('/opengraph-image');
  const isTwImage = pathname === '/twitter-image' || pathname.endsWith('/twitter-image');

  if (!isOgImage && !isTwImage) return null;

  // Derive the parent route path by stripping the image suffix
  const suffix = isOgImage ? '/opengraph-image' : '/twitter-image';
  const parentPath = canonicalPath(pathname.slice(0, -suffix.length)) || '/';

  // Match the parent path against route patterns, honoring dynamic segments.
  // Exact string equality (the previous approach) never matched a dynamic
  // route like `/blog/:slug`, so OG images for dynamic pages always 404'd.
  let route: ResolvedRoute | undefined;
  let params: Record<string, string> = {};
  for (const r of routes) {
    if (isOgImage ? !r.opengraphImageFilePath : !r.twitterImageFilePath) continue;
    const { regex, paramNames } = compilePattern(r.pattern);
    const m = regex.exec(parentPath);
    if (m) {
      route = r;
      params = Object.fromEntries(paramNames.map((name, i) => [name, safeDecodeParam(m[i + 1] ?? '')]));
      break;
    }
  }
  if (!route) return null;

  const filePath = isOgImage ? route.opengraphImageFilePath : route.twitterImageFilePath;
  if (!filePath) return null;

  try {
    const mod = await moduleLoader.load(filePath) as PageModule | undefined;
    if (!mod || typeof mod.default !== 'function') return null;

    // Called, not rendered: the tree is data for the layout engine.
    const card = await (mod.default as unknown as (props: { params: Record<string, string> }) => unknown)({ params });
    if (card instanceof Response) {
      const rendered = await maybeRenderOgResponse(card);
      return {
        status: rendered.status,
        headers: Object.fromEntries(rendered.headers),
        body: Buffer.from(await rendered.arrayBuffer()).toString('base64'),
        isBase64: true,
      };
    }

    const size = (mod as { size?: { width?: unknown; height?: unknown } }).size;
    const width = cardSide(size?.width, 1200);
    const height = cardSide(size?.height, 630);
    const svg = ogElementToSvg(serializeOgElement(card), width, height);

    // Without `sharp` the SVG itself is served: browsers show it, most
    // social networks do not.
    const png = await imageCache().get(`card-${await sha256Hex(svg)}`, () => rasterizeSvgToPng(svg, width, height));
    if (png === 'busy') return { status: 503, headers: IMAGE_BUSY, body: 'Too many images are being prepared' };
    const buffer = png ?? Buffer.from(svg, 'utf-8');
    const contentType = png ? 'image/png' : 'image/svg+xml';

    return {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=3600',
      },
      body: buffer.toString('base64'),
      isBase64: true,
    };
  } catch (err) {
    console.error('[pledgestack] OG image render error:', err);
    return null;
  }
}

function cardSide(value: unknown, fallback: number): number {
  return typeof value === 'number' && value >= 1 && value <= 4096 ? Math.floor(value) : fallback;
}

function safeDecodeParam(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}
