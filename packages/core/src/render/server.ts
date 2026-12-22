import { renderToString, renderToPipeableStream } from 'react-dom/server';
import { Writable } from 'node:stream';
import { createElement, Suspense, Component, type ReactNode, type ComponentType } from 'react';
import type { RouteMatch, ResolvedRoute, PledgeConfig, Viewport, AnyGenericModule, RenderSecurity } from 'pledgestack-shared';
import { MANIFEST_SCRIPT_ID, type PledgeManifest, splitDocumentMarkup, pledgeAssetUrl, escapeJsonForScript } from 'pledgestack-shared';
import type { PageModule, LayoutModule, LoadingModule, ErrorModule, NotFoundModule, HeadModule, HeadMetadata, TemplateModule } from '../router/types';
import { getLayoutChain } from '../router/router';
import type { RouteTree } from '../router/types';
import { renderHeadTags, renderViewportTags, mergeMetadata } from './head-tags';

export interface SSRContext {
  config: PledgeConfig;
  match: RouteMatch;
  tree: RouteTree;
  modules: Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule | TemplateModule>;
  /** Search params for the current request (Next.js 15 style page prop) */
  searchParams?: Record<string, string>;
  /**
   * Per-request security context (CSP nonce for the inline scripts React
   * emits). Leave it out for HTML that is cached and shared (ISR).
   */
  security?: RenderSecurity;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<{ fallback: ComponentType<{ error: Error; reset: () => void; children?: ReactNode }>; children?: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  reset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError && this.state.error) {
      return createElement(this.props.fallback, { error: this.state.error, reset: this.reset });
    }
    return this.props.children;
  }
}

/**
 * Default error fallback used when a route segment has no error.tsx.
 * Without this, a render crash in a page with no error boundary propagates
 * through every layout and kills the whole response — with it, layout chrome
 * survives and only the failing segment shows an error UI.
 */
function DefaultErrorFallback({ error, reset }: { error: Error; reset: () => void }) {
  return createElement(
    'div',
    { role: 'alert', style: { padding: '1rem', border: '1px solid #e5e7eb', borderRadius: '0.5rem' } },
    createElement('h2', { style: { margin: '0 0 0.5rem', fontSize: '1rem' } }, 'Something went wrong'),
    createElement('p', { style: { margin: 0, color: '#6b7280' } }, error.message || 'An unexpected error occurred.'),
    createElement('button', { onClick: reset, style: { marginTop: '0.5rem' } }, 'Try again'),
  );
}

/**
 * Renders a route match to an HTML string using SSR.
 * Wraps the page in its layout chain with loading and error boundaries.
 *
 * Delegates to the active renderer adapter if initialized (framework-agnostic).
 * Falls back to the built-in React renderer if no adapter is registered.
 */
export async function renderSSR(ctx: SSRContext): Promise<string> {
  // Try to use the renderer adapter (framework-agnostic path)
  try {
    const { getRenderer, isRendererInitialized } = await import('./renderer-manager');
    if (isRendererInitialized()) {
      const renderer = getRenderer();
      return renderer.renderToString({
        match: ctx.match,
        tree: ctx.tree,
        modules: ctx.modules as unknown as Map<string, AnyGenericModule>,
        searchParams: ctx.searchParams,
        rsc: ctx.config.rsc,
        security: ctx.security,
      });
    }
  } catch (err) {
    console.warn('[pledgestack] Custom renderer not available, using built-in:', err);
  }

  // Built-in React renderer (backward compatibility)
  const { match, tree, modules } = ctx;

  const pageModule = modules.get(match.route.filePath) as PageModule | undefined;
  if (!pageModule) {
    // Instead of crashing, render a fallback error page
    console.error(`[pledgestack] Page module not found: ${match.route.filePath}`);
    const errorModule = match.route.errorFilePath
      ? modules.get(match.route.errorFilePath) as ErrorModule | undefined
      : undefined;
    if (errorModule) {
      const errorElement = createElement(errorModule.default, {
        error: new Error(`Module not found: ${match.route.filePath}`),
        reset: () => {},
      });
      const errorHtml = renderToString(errorElement);
      return wrapHtml(errorHtml, match.route, { title: 'Module Not Found' });
    }
    return wrapHtml(
      `<div style="text-align:center;padding:2rem;font-family:sans-serif">
        <h1>Module Not Found</h1>
        <p>The page module could not be loaded: <code>${match.route.filePath}</code></p>
        <p>Try restarting the dev server or running <code>pledge build</code>.</p>
      </div>`,
      match.route,
      { title: 'Module Not Found' },
    );
  }

  // Resolve page metadata (from generateMetadata or static metadata export)
  const pageMetadata = await resolveMetadata(pageModule, match.params);

  // Resolve layout metadata and merge with page metadata (layout → page inheritance)
  const layouts = getLayoutChain(match, tree);
  let layoutMetadata: HeadMetadata = {};
  for (const layout of layouts) {
    const layoutModule = modules.get(layout.filePath) as LayoutModule | undefined;
    if (layoutModule) {
      const meta = await resolveLayoutMetadata(layoutModule, match.params);
      layoutMetadata = mergeMetadata(layoutMetadata, meta);
    }
  }
  const metadata = mergeMetadata(layoutMetadata, pageMetadata);

  // Auto-inject OG/Twitter image URLs from opengraph-image.tsx / twitter-image.tsx.
  // Use the concrete request pathname, not the route pattern — otherwise a
  // dynamic route emits a literal `/blog/:slug/opengraph-image` URL that points
  // at no real resource.
  const ogBasePath = match.pathname === '/' ? '' : match.pathname.replace(/\/$/, '');
  if (match.route.opengraphImageFilePath) {
    const ogImageUrl = `${ogBasePath}/opengraph-image`;
    if (!metadata.openGraph) metadata.openGraph = {};
    if (!metadata.openGraph.images) metadata.openGraph.images = [];
    if (!metadata.openGraph.images.includes(ogImageUrl)) {
      metadata.openGraph.images.push(ogImageUrl);
    }
  }
  if (match.route.twitterImageFilePath) {
    const twImageUrl = `${ogBasePath}/twitter-image`;
    if (!metadata.twitter) metadata.twitter = {};
    if (!metadata.twitter.images) metadata.twitter.images = [];
    if (!metadata.twitter.images.includes(twImageUrl)) {
      metadata.twitter.images.push(twImageUrl);
    }
  }

  // Build the element tree: page wrapped in loading/error boundaries, then layouts
  // Pass params and searchParams as props (Next.js 15 style)
  const searchParamsRecord = ctx.searchParams ?? {};
  let element: ReactNode = createElement(pageModule.default, {
    params: match.params,
    searchParams: searchParamsRecord,
  });

  // Wrap page in an error boundary — uses the route's error.tsx when present,
  // otherwise the built-in default so a render crash can't kill the whole
  // layout chain.
  {
    const errorModule = match.route.errorFilePath
      ? (modules.get(match.route.errorFilePath) as ErrorModule | undefined)
      : undefined;
    element = createElement(
      ErrorBoundary,
      { fallback: errorModule?.default ?? DefaultErrorFallback },
      element,
    );
  }

  // Wrap page in suspense boundary if loading.tsx exists for this route
  if (match.route.loadingFilePath) {
    const loadingModule = modules.get(match.route.loadingFilePath) as LoadingModule | undefined;
    if (loadingModule) {
      element = createElement(Suspense, { fallback: createElement(loadingModule.default, {}) }, element);
    }
  }

  // Wrap in template.tsx if it exists for this route (re-mounts on navigation)
  if (match.route.templateFilePath) {
    const templateModule = modules.get(match.route.templateFilePath) as TemplateModule | undefined;
    if (templateModule) {
      element = createElement(templateModule.default, { children: element });
    }
  }

  // Wrap in layout chain
  // getLayoutChain() is root-first: wrap innermost (leaf) layout first so the root layout ends up outermost.
  for (const layout of [...layouts].reverse()) {
    const layoutModule = modules.get(layout.filePath) as LayoutModule | undefined;
    if (layoutModule) {
      // Wrap each layout level in its own error/loading boundary if they have them
      let layoutContent: ReactNode = createElement(layoutModule.default, { children: element });

      if (layout.errorFilePath) {
        const layoutErrorModule = modules.get(layout.errorFilePath) as ErrorModule | undefined;
        if (layoutErrorModule) {
          layoutContent = createElement(ErrorBoundary, { fallback: layoutErrorModule.default }, layoutContent);
        }
      }

      if (layout.loadingFilePath) {
        const layoutLoadingModule = modules.get(layout.loadingFilePath) as LoadingModule | undefined;
        if (layoutLoadingModule) {
          layoutContent = createElement(Suspense, { fallback: createElement(layoutLoadingModule.default, {}) }, layoutContent);
        }
      }

      // Wrap layout in template.tsx if it exists for this layout segment
      if (layout.templateFilePath) {
        const layoutTemplateModule = modules.get(layout.templateFilePath) as TemplateModule | undefined;
        if (layoutTemplateModule) {
          layoutContent = createElement(layoutTemplateModule.default, { children: layoutContent });
        }
      }

      element = layoutContent;
    }
  }

  // Resolve viewport (static export or generateViewport) — page overrides layout
  const pageViewport = await resolveViewport(pageModule);
  let layoutViewport: Viewport | undefined;
  for (const layout of layouts) {
    const layoutModule = modules.get(layout.filePath) as LayoutModule | undefined;
    if (layoutModule?.viewport) {
      layoutViewport = layoutModule.viewport;
    }
  }
  const viewport = pageViewport ?? layoutViewport;

  // Resolve head: head.tsx component or generateMetadata
  const headHtml = await resolveHead(match.route, modules, metadata);

  const html = renderToString(createElement(() => element as ReactNode));
  return wrapHtml(html, match.route, metadata, headHtml, viewport);
}


/**
 * Renders the not-found page for a given route segment.
 */
export async function renderNotFound(ctx: SSRContext): Promise<string> {
  // render: 'html' — the html adapter renders not-found pages too (no React).
  const { getRenderer, isHtmlRenderer } = await import('./renderer-manager');
  if (isHtmlRenderer()) {
    return getRenderer().renderNotFound({
      match: ctx.match,
      tree: ctx.tree,
      modules: ctx.modules as unknown as Map<string, AnyGenericModule>,
    });
  }
  const { match, tree, modules } = ctx;

  // Find the closest not-found.tsx in the layout chain
  const layouts = getLayoutChain(match, tree);
  let notFoundModule: NotFoundModule | undefined;
  let notFoundRoute: ResolvedRoute | undefined;

  // Check the matched route first, then walk up the layout chain
  if (match.route.notFoundFilePath) {
    notFoundModule = modules.get(match.route.notFoundFilePath) as NotFoundModule | undefined;
    notFoundRoute = match.route;
  }

  if (!notFoundModule) {
    for (const layout of layouts) {
      if (layout.notFoundFilePath) {
        notFoundModule = modules.get(layout.notFoundFilePath) as NotFoundModule | undefined;
        notFoundRoute = layout;
        break;
      }
    }
  }

  let element: ReactNode;

  if (notFoundModule) {
    element = createElement(notFoundModule.default, {});

    // Wrap in layout chain
    // getLayoutChain() is root-first: wrap innermost (leaf) layout first so the root layout ends up outermost.
    for (const layout of [...layouts].reverse()) {
      const layoutModule = modules.get(layout.filePath) as LayoutModule | undefined;
      if (layoutModule) {
        element = createElement(layoutModule.default, { children: element });
      }
    }
  } else {
    element = createElement('div', null, '404 - Page Not Found');
  }

  // An async layout or not-found component cannot go through the
  // synchronous renderToString (it suspends and throws).
  const anyAsync = isAsyncFn(notFoundModule?.default)
    || (notFoundModule !== undefined && layouts.some((l) => isAsyncFn((modules.get(l.filePath) as LayoutModule | undefined)?.default)));
  const root = createElement(() => element as ReactNode);
  const html = anyAsync ? await renderAllToString(root) : renderToString(root);
  return wrapHtml(html, notFoundRoute ?? match.route, { title: 'Not Found' });
}

function isAsyncFn(component: unknown): boolean {
  return typeof component === 'function' && component.constructor?.name === 'AsyncFunction';
}

/** Renders a tree that may hold async components to a complete HTML string. */
function renderAllToString(node: ReactNode): Promise<string> {
  return new Promise((resolve, reject) => {
    let html = '';
    let failed = false;
    const { pipe } = renderToPipeableStream(node, {
      onAllReady() {
        if (failed) return;
        const sink = new Writable({
          write(chunk, _encoding, callback) {
            html += chunk.toString();
            callback();
          },
        });
        sink.on('finish', () => resolve(html));
        pipe(sink);
      },
      onShellError(error) { failed = true; reject(error); },
      onError(error) { failed = true; reject(error); },
    });
  });
}

/**
 * Resolves metadata from generateMetadata() or static metadata export.
 */
async function resolveMetadata(pageModule: PageModule, params: Record<string, string>): Promise<HeadMetadata> {
  if (pageModule.generateMetadata) {
    try {
      return await pageModule.generateMetadata(params);
    } catch (err) {
      console.warn('[pledgestack] generateMetadata() failed, using static metadata:', err);
    }
  }

  if (pageModule.metadata) {
    return pageModule.metadata as HeadMetadata;
  }

  return {};
}

/**
 * Resolves metadata from a layout module (generateMetadata or static metadata).
 */
async function resolveLayoutMetadata(layoutModule: LayoutModule, params: Record<string, string>): Promise<HeadMetadata> {
  if (layoutModule.generateMetadata) {
    try {
      return await layoutModule.generateMetadata(params);
    } catch (err) {
      console.warn('[pledgestack] Layout generateMetadata() failed, using static metadata:', err);
    }
  }
  if (layoutModule.metadata) {
    return layoutModule.metadata;
  }
  return {};
}

/**
 * Resolves head content from head.tsx component or falls back to metadata tags.
 */
async function resolveHead(
  route: ResolvedRoute,
  modules: Map<string, PageModule | LayoutModule | LoadingModule | ErrorModule | NotFoundModule | HeadModule | TemplateModule>,
  metadata: HeadMetadata,
): Promise<string | undefined> {
  if (route.headFilePath) {
    const headModule = modules.get(route.headFilePath) as HeadModule | undefined;
    if (headModule) {
      try {
        const headElement = createElement(headModule.default, {});
        const headContent = renderToString(headElement);
        return headContent;
      } catch (err) {
        console.warn('[pledgestack] Head component render failed, using metadata tags:', err);
      }
    }
  }
  return renderHeadTags(metadata, route);
}

/**
 * Wraps rendered content in an HTML shell with head metadata.
 */
function wrapHtml(content: string, route: ResolvedRoute, metadata: HeadMetadata, headHtml?: string, viewport?: Viewport): string {
  const headTags = headHtml ?? renderHeadTags(metadata, route);
  const viewportTags = renderViewportTags(viewport);

  // Inject pledge manifest (empty for now — will be populated by the pledge system)
  const manifest: PledgeManifest = { pledges: [] };
  const manifestScript = `<script id="${MANIFEST_SCRIPT_ID}" type="application/json">${escapeJsonForScript(JSON.stringify(manifest))}</script>`;

  // A root layout that renders a full <html> document owns head/body — hoist
  // its head children into the real head, mount only its body children.
  const doc = splitDocumentMarkup(content);
  const headInner = doc ? `${headTags}\n  ${doc.head}` : headTags;
  const bodyInner = doc ? doc.body : content;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${viewportTags || '<meta name="viewport" content="width=device-width, initial-scale=1.0" />'}
  ${headInner}
  <link rel="stylesheet" href="${pledgeAssetUrl('/__pledge__/client.css')}" />
</head>
<body>
  <div id="__pledge_root__">${bodyInner}</div>
  ${manifestScript}
  <script type="module" src="${pledgeAssetUrl('/__pledge__/client.js')}"></script>
</body>
</html>`;
}

/**
 * Resolves viewport from generateViewport() or static viewport export.
 */
async function resolveViewport(pageModule: PageModule): Promise<Viewport | undefined> {
  if (pageModule.generateViewport) {
    try {
      return await pageModule.generateViewport();
    } catch (err) {
      console.warn('[pledgestack] generateViewport() failed, using static viewport:', err);
    }
  }
  if (pageModule.viewport) {
    return pageModule.viewport;
  }
  return undefined;
}
