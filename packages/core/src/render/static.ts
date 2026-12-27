import { relative } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { PledgeConfig, ResolvedRoute, Viewport, AnyGenericModule } from 'pledgestack-shared';
import { MANIFEST_SCRIPT_ID, type PledgeManifest, splitDocumentMarkup, pledgeAssetUrl, escapeJsonForScript } from 'pledgestack-shared';
import type { PageModule, LayoutModule, HeadMetadata } from '../router/types';
import { renderHeadTags, renderViewportTags } from './head-tags';
import { createRouter } from '../router/router';
import { initRenderer, isHtmlRenderer, getRenderer } from './renderer-manager';

export interface SSGContext {
  config: PledgeConfig;
  routes: ResolvedRoute[];
  modules: Map<string, PageModule>;
}

/**
 * Generates static HTML for all routes marked as static.
 * Calls generateStaticParams for dynamic routes.
 *
 * Output is the full HTML shell (matching the SSR `wrapHtml` output) — with
 * `<head>` metadata, `#__pledge_root__`, the pledge manifest, and the client
 * hydration script — so exported pages can hydrate on the client.
 */
/**
 * The error a page that throws while prerendering fails the build with: the
 * URL, the page file relative to the project, the original message, and the
 * first stack frame inside the app when there is one.
 */
export function prerenderError(route: ResolvedRoute, pathname: string, rootDir: string | undefined, err: unknown): Error {
  const file = (rootDir && relative(rootDir, route.filePath).split('\\').join('/')) || route.filePath;
  const message = err instanceof Error ? err.message : String(err);
  const frame = err instanceof Error ? firstAppFrame(err.stack, rootDir) : undefined;
  return new Error(
    `Prerendering "${pathname}" failed in ${file}: ${message}` + (frame ? `\n    at ${frame}` : ''),
    { cause: err },
  );
}

/** The first stack frame outside node_modules and node internals. */
function firstAppFrame(stack: string | undefined, rootDir: string | undefined): string | undefined {
  for (const line of (stack ?? '').split('\n').slice(1)) {
    const frame = line.trim().replace(/^at\s+/, '');
    if (!frame || frame.includes('node_modules') || frame.includes('node:')) continue;
    if (!rootDir) return frame.split('\\').join('/');
    // Stack frames name files as paths or as file:// URLs.
    const root = rootDir.split('\\').join('/');
    return frame.split('\\').join('/').replace(/file:\/\/\/?/g, '').split(root.replace(/^\//, '')).join('.').split(root).join('.');
  }
  return undefined;
}

export async function generateStaticPages(ctx: SSGContext): Promise<Map<string, string>> {
  const output = new Map<string, string>();
  const router = createRouter(ctx.routes, ctx.config);
  // `render: 'html'` pages are pledgestack-html nodes, not React elements:
  // they prerender through the html adapter, which emits the whole document.
  if (ctx.config.render === 'html' && !isHtmlRenderer()) await initRenderer(ctx.config);
  const htmlPages = ctx.config.render === 'html';

  const renderHtmlPage = async (route: ResolvedRoute, params: Record<string, string>, pathname: string): Promise<string> => {
    const match = router.match(pathname) ?? { pathname, route, params };
    try {
      return await getRenderer().renderToString({
        match: { ...match, params },
        tree: router.tree,
        modules: ctx.modules as unknown as Map<string, AnyGenericModule>,
        searchParams: {},
      });
    } catch (err) {
      throw prerenderError(route, pathname, ctx.config.rootDir, err);
    }
  };

  /** Renders page + layout chain; splits document-shaped root layouts. */
  const renderRoute = (mod: PageModule, params: Record<string, string>, pathname: string) => {
    let element = createElement(mod.default, { params });
    const match = router.match(pathname);
    if (match) {
      for (const layout of router.getLayouts(match)) {
        const layoutModule = ctx.modules.get(layout.filePath) as LayoutModule | undefined;
        if (layoutModule?.default) {
          element = createElement(layoutModule.default, { children: element });
        }
      }
    }
    const rendered = renderToString(createElement(() => element));
    const doc = splitDocumentMarkup(rendered);
    return { content: doc ? doc.body : rendered, headExtra: doc?.head ?? '' };
  };

  /**
   * Renders one page, naming the page and its file when it throws: a bare
   * "Cannot read properties of undefined" says nothing about which of the
   * app's pages failed the build.
   */
  const prerender = (route: ResolvedRoute, mod: PageModule, params: Record<string, string>, pathname: string) => {
    try {
      return renderRoute(mod, params, pathname);
    } catch (err) {
      throw prerenderError(route, pathname, ctx.config.rootDir, err);
    }
  };

  for (const route of ctx.routes) {
    if (route.mode === 'api' || route.mode === 'rsc' || route.isLayout || route.isNotFound) continue;

    const mod = ctx.modules.get(route.filePath);
    if (!mod) continue;

    // Request-time pages: `export const dynamic = 'force-dynamic'`, and async
    // server components (they read the session, the database or cookies —
    // renderToString cannot await them, so prerendering could only fail).
    if (mod.dynamic === 'force-dynamic' || isAsyncComponent(mod.default)) continue;
    // Typed pages with search params or a loader (definePage) depend on the
    // request: one prerendered HTML would ignore `?page=2`.
    if (isRequestTimeTypedPage(mod.default)) continue;

    // Dynamic routes without generateStaticParams render per-request (SSR) —
    // there are no params to prerender with, so there is nothing to emit here.
    if (route.pattern.includes(':') && !mod.generateStaticParams) continue;

    // For dynamic routes, call generateStaticParams
    if (mod.generateStaticParams && route.pattern.includes(':')) {
      let paramsList: Awaited<ReturnType<typeof mod.generateStaticParams>>;
      try {
        paramsList = await mod.generateStaticParams();
      } catch (err) {
        // Surface the failure rather than silently emitting zero pages for
        // the route — a broken generateStaticParams should fail the build
        // loudly so the operator knows which route produced no output.
        throw new Error(
          `generateStaticParams failed for route "${route.pattern}" (${route.filePath}): ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      for (const params of paramsList) {
        const path = route.pattern.replace(/:(\w+)/g, (_, name) => params[name] ?? '');
        if (htmlPages) {
          output.set(path, await renderHtmlPage(route, params, path));
          continue;
        }
        const { content, headExtra } = prerender(route, mod, params, path);
        const metadata = await resolvePageMetadata(mod, params);
        const viewport = await resolvePageViewport(mod);
        output.set(path, wrapStaticHtml(content, route, metadata, viewport, headExtra));
      }
    } else {
      // Static route
      if (htmlPages) {
        output.set(route.pattern, await renderHtmlPage(route, {}, route.pattern));
        continue;
      }
      const { content, headExtra } = prerender(route, mod, {}, route.pattern);
      const metadata = await resolvePageMetadata(mod, {});
      const viewport = await resolvePageViewport(mod);
      output.set(route.pattern, wrapStaticHtml(content, route, metadata, viewport, headExtra));
    }
  }

  return output;
}

function isAsyncComponent(component: unknown): boolean {
  return typeof component === 'function' && component.constructor?.name === 'AsyncFunction';
}

/** `definePage()` (pledgestack-client) marks its component with this registered symbol. */
const TYPED_PAGE = Symbol.for('pledgestack.page');

/** A `definePage()` page that reads search params or loads data per request. */
function isRequestTimeTypedPage(component: unknown): boolean {
  if (typeof component !== 'function') return false;
  const info = (component as unknown as Record<symbol, { search?: unknown; hasLoader?: boolean } | undefined>)[TYPED_PAGE];
  return Boolean(info && (info.search || info.hasLoader));
}

/**
 * Resolves metadata for a page module — `generateMetadata(params)` takes
 * precedence over the static `metadata` export.
 */
async function resolvePageMetadata(mod: PageModule, params: Record<string, string>): Promise<HeadMetadata> {
  if (mod.generateMetadata) {
    try {
      return await mod.generateMetadata(params);
    } catch (err) {
      console.warn(`[pledgestack] generateMetadata() failed for SSG page, using static metadata:`, err);
    }
  }
  return (mod.metadata as HeadMetadata | undefined) ?? {};
}

/**
 * Resolves viewport from `generateViewport()` or the static `viewport` export.
 */
async function resolvePageViewport(mod: PageModule): Promise<Viewport | undefined> {
  if (mod.generateViewport) {
    try {
      return await mod.generateViewport();
    } catch (err) {
      console.warn('[pledgestack] generateViewport() failed for SSG page, using static viewport:', err);
    }
  }
  return mod.viewport;
}

/**
 * Wraps SSG-rendered content in the same HTML shell as the SSR renderer —
 * head tags, viewport, `#__pledge_root__`, pledge manifest, and the client
 * hydration script. Without this shell the page is a bare fragment that
 * cannot hydrate.
 */
function wrapStaticHtml(content: string, route: ResolvedRoute, metadata: HeadMetadata, viewport?: Viewport, headExtra = ''): string {
  const headTags = renderHeadTags(metadata, route);
  const viewportTags = renderViewportTags(viewport);

  const manifest: PledgeManifest = { pledges: [] };
  const manifestScript = `<script id="${MANIFEST_SCRIPT_ID}" type="application/json">${escapeJsonForScript(JSON.stringify(manifest))}</script>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${viewportTags || '<meta name="viewport" content="width=device-width, initial-scale=1.0" />'}
  ${headTags}
  ${headExtra}
  <link rel="stylesheet" href="${pledgeAssetUrl('/__pledge__/client.css')}" />
</head>
<body>
  <div id="__pledge_root__">${content}</div>
  ${manifestScript}
  <script type="module" src="${pledgeAssetUrl('/__pledge__/client.js')}"></script>
</body>
</html>`;
}
