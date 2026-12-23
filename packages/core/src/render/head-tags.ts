/**
 * Head tags for React pages: the shared implementation (pledgestack-shared
 * `head-tags.ts`) under the names this package always exported, so both
 * renderers send the same tags.
 */
import { escapeHtml, renderMetadataHeadTags, type ResolvedRoute } from 'pledgestack-shared';
import type { HeadMetadata } from '../router/types';

export { renderViewportMetaTags as renderViewportTags, mergeHeadMetadata as mergeMetadata } from 'pledgestack-shared';

/** Escapes HTML entities in a string to prevent XSS. */
export function escapeHtmlShared(str: string): string {
  return escapeHtml(str);
}

/** The head tags of a page. */
export function renderHeadTags(metadata: HeadMetadata, route?: ResolvedRoute): string {
  return renderMetadataHeadTags(metadata, route);
}
