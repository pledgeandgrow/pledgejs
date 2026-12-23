import type { ScannedFile } from './scanner';
import type { ResolvedRoute, PledgeConfig, RenderMode, Runtime } from 'pledgestack-shared';
import { FILE_CONVENTIONS, PARALLEL_ROUTE_PATTERN, INTERCEPT_ROUTE_SEGMENT_PATTERN, INTERCEPT_ROUTE_PATTERN } from 'pledgestack-shared';
import { pathToPattern } from '../router/match';

/**
 * Resolves scanned files into ResolvedRoute objects.
 * Groups convention files (loading, error, not-found, head) by directory
 * and attaches them to their associated page or route handler.
 *
 * Supports:
 * - Route groups (group) — logical grouping without URL impact
 * - Parallel routes @slot — independent route trees rendered in layout
 * - Intercepting routes (..)folder — route interception for modals
 */
export function resolveRoutes(files: ScannedFile[], config: PledgeConfig): ResolvedRoute[] {
  const routes: ResolvedRoute[] = [];

  // Group files by their directory path
  const byDirectory = new Map<string, ScannedFile[]>();
  for (const file of files) {
    const dir = file.segments.slice(0, -1).join('/');
    if (!byDirectory.has(dir)) byDirectory.set(dir, []);
    byDirectory.get(dir)!.push(file);
  }

  // Parallel slot pages (`dashboard/@modal/page.tsx`), keyed
  // `<parent dir>:<slot name>`. Collected in a first pass: a layout must see
  // its slots whatever order the directories were scanned in.
  const slotPages = new Map<string, ScannedFile>();
  for (const [dir, dirFiles] of byDirectory) {
    const segs = dir.split('/').filter(Boolean);
    const slotIdx = segs.findIndex((s) => PARALLEL_ROUTE_PATTERN.test(s));
    const page = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.page);
    if (slotIdx === -1 || !page) continue;
    const slotName = segs[slotIdx].match(PARALLEL_ROUTE_PATTERN)?.[1] ?? '';
    slotPages.set(`${segs.slice(0, slotIdx).join('/')}:${slotName}`, page);
  }

  for (const [dir, dirFiles] of byDirectory) {
    // Find the primary route file (page or route handler) in this directory
    const pageFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.page);
    const routeFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.route);

    // Find convention files in this directory
    const loadingFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.loading);
    const errorFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.error);
    const notFoundFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS['not-found']);
    const headFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.head);
    const templateFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.template);
    const ogImageFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS['opengraph-image']);
    const twImageFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS['twitter-image']);

    // Check if this directory is inside a parallel route slot (@slot)
    const dirSegments = dir.split('/').filter(Boolean);
    const slotIndex = dirSegments.findIndex((s) => PARALLEL_ROUTE_PATTERN.test(s));
    const isSlotPage = slotIndex !== -1 && !!pageFile;

    // Check if this is an intercepting route
    const interceptSegment = dirSegments.find((s) => INTERCEPT_ROUTE_SEGMENT_PATTERN.test(s) || INTERCEPT_ROUTE_PATTERN.test(s));
    const interceptMatch = interceptSegment?.match(INTERCEPT_ROUTE_SEGMENT_PATTERN);
    const interceptLevel = interceptMatch ? (interceptMatch[0].match(/\./g)?.length ?? 1) - 1 : undefined;

    // If this directory has a page or route file, create a route with attached
    // conventions. A slot page is not a route of its own: it renders inside
    // its parent layout's slot, and registering it under the parent's URL
    // made it replace the parent's page.
    if ((pageFile || routeFile) && !isSlotPage) {
      const primary = pageFile ?? routeFile!;
      const isRoute = !!routeFile;
      const routeDirSegments = primary.segments.slice(0, -1);
      const pattern = pathToPattern(routeDirSegments.join('/'));
      const mode: RenderMode = isRoute ? 'api' : 'ssr';
      const runtime: Runtime = config.defaultRuntime;

      routes.push({
        filePath: primary.absolutePath,
        pattern,
        dir: routeDirSegments.join('/'),
        mode,
        runtime,
        isLayout: false,
        isErrorBoundary: false,
        isLoading: false,
        isNotFound: false,
        loadingFilePath: loadingFile?.absolutePath,
        errorFilePath: errorFile?.absolutePath,
        notFoundFilePath: notFoundFile?.absolutePath,
        headFilePath: headFile?.absolutePath,
        templateFilePath: templateFile?.absolutePath,
        opengraphImageFilePath: ogImageFile?.absolutePath,
        twitterImageFilePath: twImageFile?.absolutePath,
        interceptLevel,
      });
    }

    // Layout files apply to every page/route in their directory (and below),
    // so they register regardless of whether a page.tsx/route.ts sits next to
    // them. Gating on !pageFile used to drop the root layout whenever it was
    // colocated with a page — the most common case.
    const layoutFile = dirFiles.find((f) => f.convention === FILE_CONVENTIONS.layout);
    if (layoutFile) {
      const layoutDirSegments = layoutFile.segments.slice(0, -1);
      const pattern = pathToPattern(layoutDirSegments.join('/'));

      // Collect slots for this layout
      const slots: Record<string, string> = {};
      const layoutDir = layoutDirSegments.join('/');
      for (const [slotKey, slotFile] of slotPages.entries()) {
        const [parentDir, slotName] = slotKey.split(':');
        if (parentDir === layoutDir) {
          slots[slotName] = slotFile.absolutePath;
        }
      }

      routes.push({
        filePath: layoutFile.absolutePath,
        pattern,
        dir: layoutDir,
        mode: 'ssr',
        runtime: config.defaultRuntime,
        isLayout: true,
        isErrorBoundary: false,
        isLoading: false,
        isNotFound: false,
        loadingFilePath: loadingFile?.absolutePath,
        errorFilePath: errorFile?.absolutePath,
        notFoundFilePath: notFoundFile?.absolutePath,
        headFilePath: headFile?.absolutePath,
        slots: Object.keys(slots).length > 0 ? slots : undefined,
        opengraphImageFilePath: ogImageFile?.absolutePath,
        twitterImageFilePath: twImageFile?.absolutePath,
      });
    }

    // Handle standalone not-found at root level
    if (notFoundFile && !pageFile && !routeFile && !layoutFile) {
      const nfDirSegments = notFoundFile.segments.slice(0, -1);
      const pattern = nfDirSegments.length === 0 ? '/404' : pathToPattern(nfDirSegments.join('/'));
      routes.push({
        filePath: notFoundFile.absolutePath,
        pattern,
        mode: 'ssr',
        runtime: config.defaultRuntime,
        isLayout: false,
        isErrorBoundary: false,
        isLoading: false,
        isNotFound: true,
      });
    }
  }

  // The root global-error.tsx answers for every route.
  const globalError = byDirectory.get('')?.find((f) => f.convention === FILE_CONVENTIONS['global-error'])?.absolutePath;
  if (globalError) for (const route of routes) route.globalErrorFilePath = globalError;

  return routes;
}
