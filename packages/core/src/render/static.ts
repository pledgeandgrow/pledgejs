import { relative } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { PledgeConfig, ResolvedRoute, Viewport, AnyGenericModule } from 'pledgestack-shared';
import { MANIFEST_SCRIPT_ID, type PledgeManifest, checkPageInput, pageInputSpec, pageProps, splitDocumentMarkup, pledgeAssetUrl, escapeJsonForScript, resolveRouteHead } from 'pledgestack-shared';
import type { PageModule, LayoutModule, HeadMetadata } from '../router/types';
import { renderHeadTags, renderViewportTags, mergeMetadata } from './head-tags';
import { createRouter } from '../router/router';
import { initRenderer, isHtmlRenderer, getRenderer } from './renderer-manager';
import { RequestDataError, withoutRequest } from './prerender-scope';
import { isSuspended } from './suspended';

export interface SSGContext {
  config: PledgeConfig;
  routes: ResolvedRoute[];
  modules: Map<string, PageModule>;
  /** Called for each page that is rendered per request instead, with the reason. */
  onPerRequest?: (page: { path: string; reason: string }) => void;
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

  // The page being rendered, not what its address matches: a param value can
  // spell the address of a sibling page, which may have other layouts.
  const layoutsOf = (route: ResolvedRoute, params: Record<string, string>, pathname: string) =>
    router.getLayouts({ pathname, route, params });
  const fileName = (filePath: string) => (ctx.config.rootDir ? relative(ctx.config.rootDir, filePath) : filePath).split('\\').join('/');

  /** The page's route match, its params checked. A stored page has no search params: those pages render per request. */
  const checkedMatch = (route: ResolvedRoute, params: Record<string, string>, pathname: string) => {
    const file = fileName(route.filePath);
    const checked = checkPageInput(ctx.modules.get(route.filePath), params, {}, file);
    if (!checked.ok) throw new Error(`generateStaticParams() gives ${JSON.stringify(params)}, which \`input.${checked.part}\` of the page refuses`);
    return { pathname, route, params, input: checked.input };
  };

  const renderHtmlPage = async (route: ResolvedRoute, params: Record<string, string>, pathname: string): Promise<string> => {
    try {
      return await getRenderer().renderToString({
        match: checkedMatch(route, params, pathname),
        tree: router.tree,
        modules: ctx.modules as unknown as Map<string, AnyGenericModule>,
        searchParams: {},
        siteUrl: ctx.config.siteUrl,
      });
    } catch (err) {
      throw prerenderError(route, pathname, ctx.config.rootDir, err);
    }
  };

  /**
   * Why a page cannot be stored, or undefined. An async layout counts like an
   * async page, for both renderers: it reads the session or the database, and
   * one stored copy would show the same menu to every visitor.
   */
  const perRequestReason = (route: ResolvedRoute, mod: PageModule, params: Record<string, string>, pathname: string): string | undefined => {
    if (mod.dynamic === 'force-dynamic') return `${fileName(route.filePath)} sets dynamic = 'force-dynamic'`;
    if (isAsyncComponent(mod.default)) return `${fileName(route.filePath)} is async`;
    // Typed pages with search params or a loader (definePage) depend on the
    // request: one prerendered HTML would ignore `?page=2`.
    if (isRequestTimeTypedPage(mod.default)) return `${fileName(route.filePath)} reads search params or has a loader`;
    if (pageInputSpec(mod, fileName(route.filePath))?.searchParams) return `${fileName(route.filePath)} checks search params`;
    for (const layout of layoutsOf(route, params, pathname)) {
      const layoutModule = ctx.modules.get(layout.filePath);
      if (layoutModule?.dynamic === 'force-dynamic') return `${fileName(layout.filePath)} sets dynamic = 'force-dynamic'`;
      if (isAsyncComponent(layoutModule?.default)) return `${fileName(layout.filePath)} is async`;
    }
    return undefined;
  };

  /** Renders page + layout chain; splits document-shaped root layouts. */
  const renderRoute = (route: ResolvedRoute, mod: PageModule, params: Record<string, string>, pathname: string) => {
    const props = pageProps(checkedMatch(route, params, pathname));
    let element = createElement(mod.default, { params: props.params });
    for (const layout of layoutsOf(route, params, pathname)) {
      const layoutModule = ctx.modules.get(layout.filePath) as LayoutModule | undefined;
      if (layoutModule?.default) {
        element = createElement(layoutModule.default, { children: element });
      }
    }
    const rendered = renderToString(createElement(() => element));
    const doc = splitDocumentMarkup(rendered);
    return { content: doc ? doc.body : rendered, headExtra: doc?.head ?? '' };
  };

  /** Metadata and viewport of one page, its layouts included. */
  const headFor = (route: ResolvedRoute, mod: PageModule, params: Record<string, string>, pathname: string) => {
    const layouts = layoutsOf(route, params, pathname).map((layout) => ctx.modules.get(layout.filePath));
    return resolveRouteHead(mod, layouts, params, mergeMetadata, { route, siteUrl: ctx.config.siteUrl });
  };

  /**
   * Renders one page, naming the page and its file when it throws: a bare
   * "Cannot read properties of undefined" says nothing about which of the
   * app's pages failed the build.
   */
  const prerender = (route: ResolvedRoute, mod: PageModule, params: Record<string, string>, pathname: string) => {
    try {
      return renderRoute(route, mod, params, pathname);
    } catch (err) {
      throw prerenderError(route, pathname, ctx.config.rootDir, err);
    }
  };

  /** Stores one page, unless it needs the request of the visitor. */
  const emit = async (route: ResolvedRoute, mod: PageModule, params: Record<string, string>, path: string) => {
    let reason: string;
    try {
      output.set(path, await withoutRequest(async () => {
        if (htmlPages) return renderHtmlPage(route, params, path);
        const { content, headExtra } = prerender(route, mod, params, path);
        const { metadata, viewport } = await headFor(route, mod, params, path);
        return wrapStaticHtml(content, route, metadata, viewport, headExtra);
      }));
      return;
    } catch (err) {
      if (err instanceof RequestDataError) reason = `it ${err.message}`;
      // An async component further down, or a wrapper around an async page:
      // only the streaming renderer of the server can wait for it.
      else if (isSuspended(err)) reason = 'it renders an async component';
      else throw err;
    }
    ctx.onPerRequest?.({ path, reason });
  };

  for (const route of ctx.routes) {
    if (route.mode === 'api' || route.mode === 'rsc' || route.isLayout || route.isNotFound) continue;

    const mod = ctx.modules.get(route.filePath);
    if (!mod) continue;

    // Request-time pages. The layouts depend on the route's folder, not on
    // its params, so this holds for every address of the route, and
    // generateStaticParams need not run for pages that are not stored.
    const reason = perRequestReason(route, mod, {}, route.pattern);
    if (reason) {
      ctx.onPerRequest?.({ path: route.pattern, reason });
      continue;
    }

    // Dynamic routes without generateStaticParams render per-request (SSR) —
    // there are no params to prerender with, so there is nothing to emit here.
    const hasParams = /[:*]/.test(route.pattern);
    if (hasParams && !mod.generateStaticParams) {
      ctx.onPerRequest?.({ path: route.pattern, reason: `${fileName(route.filePath)} has no generateStaticParams` });
      continue;
    }

    // For dynamic routes, call generateStaticParams
    if (mod.generateStaticParams && hasParams) {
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
        const path = concretePath(route.pattern, params);
        await emit(route, mod, params, path);
      }
    } else {
      // Static route
      await emit(route, mod, {}, route.pattern);
    }
  }

  return output;
}

function isAsyncComponent(component: unknown): boolean {
  return typeof component === 'function' && component.constructor?.name === 'AsyncFunction';
}

/** The address of a route with its params filled in (`:slug` and `*slug`). */
function concretePath(pattern: string, params: Record<string, string>): string {
  return pattern.replace(/[:*](\w+)/g, (_, name: string) => {
    const value: unknown = params[name] ?? '';
    const text = Array.isArray(value) ? value.join('/') : String(value);
    // The address becomes a file path: it must stay in the output folder.
    if (text.split(/[\\/]/).includes('..') || text.includes('\0')) throw new Error(`Unsafe static param value for "${name}": ${JSON.stringify(value)}`);
    return text;
  });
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
