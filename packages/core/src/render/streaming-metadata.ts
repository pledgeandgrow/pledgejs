/**
 * Streaming metadata — placeholder head tags plus a client-side injector that
 * swaps in real metadata once an async `generateMetadata()` resolves.
 *
 * NOTE: this is only useful for a genuinely progressive response, where the
 * shell (with placeholder head) is flushed before `generateMetadata()`
 * resolves. It is NOT used by the buffered `renderSSRStream` path, which resolves
 * metadata up front and emits the real tags directly (no placeholder flash).
 * Using it on a buffered response would always flash placeholder → real.
 *
 * This module provides:
 * - `createStreamingMetadata()` — starts metadata resolution, returns placeholder + injector
 * - `renderPlaceholderHead()` — renders placeholder tags for the initial shell
 * - `createMetadataInjectorScript()` — creates the inline script that swaps placeholders
 */

import type { HeadMetadata } from '../router/types';
import { titleText, type ResolvedRoute } from 'pledgestack-shared';
import { renderHeadTags } from './head-tags';
import { scriptSafeStringLiteral } from './security';

const PLACEHOLDER_ID = '__pledge_meta__';

/**
 * Result of starting streaming metadata resolution.
 */
export interface StreamingMetadataResult {
  /** Placeholder HTML to include in the initial shell */
  placeholder: string;
  /** Promise that resolves to the injector script HTML (empty if metadata resolved sync) */
  injector: Promise<string>;
}

/**
 * Starts metadata resolution. If `generateMetadata` is sync or fast,
 * returns the real tags immediately. If it's async, returns placeholders
 * and an injector script that updates them post-hydration.
 *
 * @param metadataPromise - The pending metadata promise (or resolved value)
 * @param route - The matched route (for fallback metadata)
 * @param timeoutMs - Max time to wait before falling back to placeholder (default: 50ms)
 */
export function createStreamingMetadata(
  metadataPromise: Promise<HeadMetadata> | HeadMetadata,
  route: ResolvedRoute,
  timeoutMs: number = 50,
  cspNonce?: string,
): StreamingMetadataResult {
  // If metadata is already resolved (sync), return real tags
  if (!(metadataPromise instanceof Promise)) {
    return {
      placeholder: renderHeadTags(metadataPromise, route),
      injector: Promise.resolve(''),
    };
  }

  // Check if metadata resolves within the timeout
  // If yes, use real tags (no flash). If no, use placeholder + injector.
  let metadataTimer: ReturnType<typeof setTimeout> | undefined;
  const racePromise = Promise.race([
    metadataPromise.then((m) => ({ metadata: m, timedOut: false })),
    new Promise<{ metadata: null; timedOut: true }>((resolve) => {
      metadataTimer = setTimeout(() => resolve({ metadata: null, timedOut: true }), timeoutMs);
    }),
  ]).finally(() => {
    if (metadataTimer) clearTimeout(metadataTimer);
  });

  // Start with placeholder
  const placeholder = renderPlaceholderHead(route);

  // The injector resolves after we know whether to inject or not
  const injector = racePromise.then(async (result) => {
    if (!result.timedOut && result.metadata) {
      // Metadata resolved in time — no injection needed, placeholder was already correct
      // But we used a placeholder, so we need to inject the real tags
      return createMetadataInjectorScript(result.metadata, cspNonce);
    }

    // Timed out — wait for the real metadata and inject when ready
    try {
      const metadata = await metadataPromise;
      return createMetadataInjectorScript(metadata, cspNonce);
    } catch {
      return '';
    }
  });

  return { placeholder, injector };
}

/**
 * Renders placeholder head tags for the initial HTML shell.
 * Uses route-level static metadata if available, otherwise generic defaults.
 */
export function renderPlaceholderHead(route: ResolvedRoute): string {
  const tags: string[] = [];

  const title = route.metadata?.title ?? 'PledgeStack App';
  tags.push(`<title id="${PLACEHOLDER_ID}-title">${escapeHtml(title)}</title>`);

  // Placeholder meta tags with data attributes for replacement
  tags.push(`<meta id="${PLACEHOLDER_ID}-description" name="description" content="" data-placeholder="true" />`);

  return tags.join('\n  ');
}

/**
 * Creates an inline <script> that replaces placeholder title/meta tags
 * with the real metadata values. Runs immediately when parsed.
 */
export function createMetadataInjectorScript(metadata: HeadMetadata, cspNonce?: string): string {
  const updates: string[] = [];

  // scriptSafeStringLiteral <-escapes so metadata like
  // "</script><script>alert(1)</script>" can never terminate the inline script.
  const title = titleText(metadata.title);
  if (title) {
    updates.push(`document.getElementById('${PLACEHOLDER_ID}-title').textContent = ${scriptSafeStringLiteral(title)};`);
  }

  if (metadata.description) {
    updates.push(`{
  var m = document.getElementById('${PLACEHOLDER_ID}-description');
  if (m) { m.setAttribute('content', ${scriptSafeStringLiteral(metadata.description)}); m.removeAttribute('data-placeholder'); }
}`);
  }

  // Everything the placeholder did not have, from the one place that knows all tags.
  const [, ...extraTags] = renderHeadTags({ ...metadata, title: undefined, description: undefined }).split('\n  ');

  // Build the injector script
  const scriptLines: string[] = [];

  // Update existing placeholders
  scriptLines.push(...updates);

  // Inject extra tags into <head>
  if (extraTags.length > 0) {
    const tagsJson = scriptSafeStringLiteral(extraTags.join('\n  '));
    scriptLines.push(`{
  var head = document.head;
  var range = document.createRange();
  range.selectNode(head);
  var frag = range.createContextualFragment(${tagsJson});
  head.appendChild(frag);
}`);
  }

  if (scriptLines.length === 0) return '';

  // Inline executable script — needs the request's CSP nonce to run under a
  // strict script-src policy (no 'unsafe-inline').
  const nonceAttr = cspNonce ? ` nonce="${cspNonce}"` : '';
  return `<script${nonceAttr}>(function(){${scriptLines.join('\n')}})();</script>`;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
