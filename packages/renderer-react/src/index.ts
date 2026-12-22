/**
 * React renderer adapter for PledgeStack.
 *
 * Implements the RendererAdapter interface using React 19's server-side rendering
 * APIs (renderToString, renderToPipeableStream) and React Server Components
 * (react-server-dom-webpack).
 *
 * This adapter also integrates:
 * - Real RSC via react-server-dom-webpack/server (flight payload generation)
 * - PPR (Partial Prerendering) — static shell + dynamic holes
 * - Proper client hydration with actual hydrateRoot() call
 */

import { renderToString, renderToPipeableStream } from 'react-dom/server';
import { createElement, Suspense, Component, type ReactNode, type ComponentType } from 'react';
import { Writable } from 'node:stream';
import type {
  RendererAdapter,
  RenderContext,
  Framework,
  HeadMetadata,
  ClientScriptOptions,
} from 'pledgestack-shared';
import { MANIFEST_SCRIPT_ID, type PledgeManifest, pageDataScript, applyScriptSecurity, escapeJsonForScript, scriptSafeStringLiteral, scriptSecurityAttrs, splitDocumentMarkup, progressiveDocument, pledgeAssetUrl, isControlFlowError } from 'pledgestack-shared';
import type { RouteTree } from 'pledgestack-shared';
import { setSproutCreateElement, type SproutCreateElement } from 'pledgestack-shared';
import { getLayoutChain } from './layout-chain';
import { renderHeadTags, renderViewportTags, mergeMetadata } from './head-tags';

// Vanilla sprouts (pledgestack/sprout) render inside React-rendered pages
// with this React's createElement, without importing React themselves.
setSproutCreateElement(createElement as unknown as SproutCreateElement);

// --- Module type cast helpers ---

interface ReactPageModule {
  default: ComponentType<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
  viewport?: import('pledgestack-shared').Viewport;
  generateStaticParams?: () => Promise<Record<string, string>[]>;
  generateMetadata?: (params: Record<string, string>) => Promise<HeadMetadata> | HeadMetadata;
  generateViewport?: () => Promise<import('pledgestack-shared').Viewport> | import('pledgestack-shared').Viewport;
  revalidate?: number;
  dynamic?: 'auto' | 'force-dynamic' | 'force-static' | 'error';
  dynamicParams?: boolean;
}

interface ReactLayoutModule {
  default: ComponentType<{ children: ReactNode }>;
  metadata?: HeadMetadata;
  generateMetadata?: (params: Record<string, string>) => Promise<HeadMetadata> | HeadMetadata;
  viewport?: import('pledgestack-shared').Viewport;
}

interface ReactLoadingModule { default: ComponentType<Record<string, unknown>>; }
interface ReactErrorModule { default: ComponentType<{ error: Error; reset: () => void; children?: ReactNode }>; }
interface ReactNotFoundModule { default: ComponentType<Record<string, unknown>>; }
interface ReactHeadModule { default: ComponentType<Record<string, unknown>>; }
interface ReactTemplateModule { default: ComponentType<{ children: ReactNode }>; }

function asPage(mod: unknown): ReactPageModule | undefined {
  const m = mod as ReactPageModule;
  return typeof m?.default === 'function' || typeof m?.default === 'object' ? m : undefined;
}
function asLayout(mod: unknown): ReactLayoutModule | undefined {
  const m = mod as ReactLayoutModule;
  return typeof m?.default === 'function' || typeof m?.default === 'object' ? m : undefined;
}
function asLoading(mod: unknown): ReactLoadingModule | undefined {
  const m = mod as ReactLoadingModule;
  return typeof m?.default === 'function' || typeof m?.default === 'object' ? m : undefined;
}
function asError(mod: unknown): ReactErrorModule | undefined {
  const m = mod as ReactErrorModule;
  return typeof m?.default === 'function' || typeof m?.default === 'object' ? m : undefined;
}
function asNotFound(mod: unknown): ReactNotFoundModule | undefined {
  const m = mod as ReactNotFoundModule;
  return typeof m?.default === 'function' || typeof m?.default === 'object' ? m : undefined;
}
function asHead(mod: unknown): ReactHeadModule | undefined {
  const m = mod as ReactHeadModule;
  return typeof m?.default === 'function' || typeof m?.default === 'object' ? m : undefined;
}
function asTemplate(mod: unknown): ReactTemplateModule | undefined {
  const m = mod as ReactTemplateModule;
  return typeof m?.default === 'function' || typeof m?.default === 'object' ? m : undefined;
}

// --- Error Boundary ---

interface ErrorBoundaryState { hasError: boolean; error: Error | null; }

class ErrorBoundary extends Component<
  { fallback: ComponentType<{ error: Error; reset: () => void; children?: ReactNode }>; children?: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  reset = () => { this.setState({ hasError: false, error: null }); };

  render() {
    if (this.state.hasError && this.state.error) {
      return createElement(this.props.fallback, { error: this.state.error, reset: this.reset });
    }
    return this.props.children;
  }
}

// --- Helpers ---

async function resolveMetadata(pageModule: ReactPageModule, params: Record<string, string>): Promise<HeadMetadata> {
  if (pageModule.generateMetadata) {
    try { return await pageModule.generateMetadata(params); } catch { /* fall through */ }
  }
  if (pageModule.metadata) return pageModule.metadata as HeadMetadata;
  return {};
}

async function resolveLayoutMetadata(layoutModule: ReactLayoutModule, params: Record<string, string>): Promise<HeadMetadata> {
  if (layoutModule.generateMetadata) {
    try { return await layoutModule.generateMetadata(params); } catch { /* fall through */ }
  }
  if (layoutModule.metadata) return layoutModule.metadata;
  return {};
}

async function resolveViewport(pageModule: ReactPageModule): Promise<import('pledgestack-shared').Viewport | undefined> {
  if (pageModule.generateViewport) {
    try { return await pageModule.generateViewport(); } catch { /* fall through */ }
  }
  if (pageModule.viewport) return pageModule.viewport;
  return undefined;
}

async function resolveHead(
  route: import('pledgestack-shared').ResolvedRoute,
  // Callers pass RenderContext.modules, typed Map<string, AnyGenericModule>
  // (the framework-agnostic shared type) — asHead() below safely narrows
  // individual lookups to ReactHeadModule, so this accepts the same broad
  // type its callers actually have instead of forcing an upstream cast.
  modules: Map<string, import('pledgestack-shared').AnyGenericModule>,
  metadata: HeadMetadata,
): Promise<string | undefined> {
  if (route.headFilePath) {
    const headModule = asHead(modules.get(route.headFilePath));
    if (headModule) {
      try {
        return renderToString(createElement(headModule.default, {}));
      } catch { /* fall through */ }
    }
  }
  return renderHeadTags(metadata, route);
}

/** An `async function` component (server component or typed page with a loader). */
function isAsyncComponent(component: unknown): boolean {
  return typeof component === 'function' && component.constructor?.name === 'AsyncFunction';
}

/**
 * Renders a tree that may contain async components to a complete HTML string
 * (waits for everything, like renderToString would for a synchronous tree).
 * Any render error rejects, as renderToString would throw.
 */
function renderToStringAsync(node: ReactNode, nonce?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let html = '';
    let failed = false;
    const { pipe } = renderToPipeableStream(node, {
      nonce,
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
 * True when the page, a layout or a template of the matched chain is an
 * `async function` component. The synchronous renderToString cannot render
 * those (it suspends and fails), so such trees go through renderToStringAsync.
 */
function chainHasAsync(ctx: RenderContext): boolean {
  const { match, modules } = ctx;
  if (isAsyncComponent(asPage(modules.get(match.route.filePath))?.default)) return true;
  if (match.route.templateFilePath && isAsyncComponent(asTemplate(modules.get(match.route.templateFilePath))?.default)) return true;
  for (const layout of getLayoutChain(match, ctx.tree as RouteTree)) {
    if (isAsyncComponent(asLayout(modules.get(layout.filePath))?.default)) return true;
    if (layout.templateFilePath && isAsyncComponent(asTemplate(modules.get(layout.templateFilePath))?.default)) return true;
  }
  return false;
}

/** Renders with the synchronous renderer, or the async one when the tree needs it. */
function renderTree(node: ReactNode, useAsync: boolean, nonce?: string): Promise<string> {
  return useAsync
    ? renderToStringAsync(createElement(() => node), nonce)
    : Promise.resolve(renderToString(createElement(() => node)));
}

/**
 * An async page is awaited before React renders anything, so a `redirect()`,
 * `notFound()` or HTTP error it throws rejects the render — instead of
 * surfacing inside a Suspense boundary (loading.tsx) after a 200 shell went
 * out. Any other error is rethrown from inside the tree, where React handles
 * it as it did before.
 */
async function resolvePageNode(component: ComponentType<Record<string, unknown>>, props: Record<string, unknown>): Promise<ReactNode> {
  try {
    return await (component as unknown as (p: Record<string, unknown>) => Promise<ReactNode>)(props);
  } catch (err) {
    if (isControlFlowError(err)) throw err;
    // Still an async component, so the error surfaces exactly where and
    // when it did before (after the shell, inside loading.tsx's boundary).
    const Failed = async (): Promise<ReactNode> => { throw err; };
    return createElement(Failed);
  }
}

// --- Element tree builder ---

async function buildElementTree(ctx: RenderContext, forPrerender = false): Promise<ReactNode> {
  const { match, modules } = ctx;
  const tree = ctx.tree as RouteTree;
  const pageModule = asPage(modules.get(match.route.filePath));
  if (!pageModule) throw new Error(`Page module not found: ${match.route.filePath}`);

  const searchParamsRecord = forPrerender ? {} : (ctx.searchParams ?? {});
  const pageProps = {
    params: forPrerender ? {} : match.params,
    searchParams: searchParamsRecord,
  };
  let element: ReactNode = !forPrerender && isAsyncComponent(pageModule.default)
    ? await resolvePageNode(pageModule.default, pageProps)
    : createElement(pageModule.default, pageProps);

  // Error boundary
  if (match.route.errorFilePath) {
    const errorModule = asError(modules.get(match.route.errorFilePath));
    if (errorModule) {
      element = createElement(ErrorBoundary, { fallback: errorModule.default }, element);
    }
  }

  // Suspense / loading
  if (match.route.loadingFilePath) {
    const loadingModule = asLoading(modules.get(match.route.loadingFilePath));
    if (loadingModule) {
      element = createElement(Suspense, { fallback: createElement(loadingModule.default, {}) }, element);
    }
  }

  // Template
  if (match.route.templateFilePath) {
    const templateModule = asTemplate(modules.get(match.route.templateFilePath));
    if (templateModule) {
      element = createElement(templateModule.default, { children: element });
    }
  }

  // Layout chain
  const layouts = getLayoutChain(match, tree);
  // getLayoutChain() is root-first: wrap innermost (leaf) layout first so the root layout ends up outermost.
  for (const layout of [...layouts].reverse()) {
    const layoutModule = asLayout(modules.get(layout.filePath));
    if (layoutModule) {
      let layoutContent: ReactNode = createElement(layoutModule.default, { children: element });

      if (layout.errorFilePath) {
        const layoutErrorModule = asError(modules.get(layout.errorFilePath));
        if (layoutErrorModule) {
          layoutContent = createElement(ErrorBoundary, { fallback: layoutErrorModule.default }, layoutContent);
        }
      }

      if (layout.loadingFilePath) {
        const layoutLoadingModule = asLoading(modules.get(layout.loadingFilePath));
        if (layoutLoadingModule) {
          layoutContent = createElement(Suspense, { fallback: createElement(layoutLoadingModule.default, {}) }, layoutContent);
        }
      }

      if (layout.templateFilePath) {
        const layoutTemplateModule = asTemplate(modules.get(layout.templateFilePath));
        if (layoutTemplateModule) {
          layoutContent = createElement(layoutTemplateModule.default, { children: layoutContent });
        }
      }

      element = layoutContent;
    }
  }

  return element;
}

// --- HTML shell wrapper ---

function wrapHtml(
  content: string,
  route: import('pledgestack-shared').ResolvedRoute,
  metadata: HeadMetadata,
  headHtml?: string,
  viewport?: import('pledgestack-shared').Viewport,
  extraScripts = '',
  routeData?: { params: Record<string, string>; searchParams: Record<string, string>; pattern: string },
): string {
  const headTags = headHtml ?? renderHeadTags(metadata, route);
  const viewportTags = renderViewportTags(viewport);
  const manifest: PledgeManifest = { pledges: [] };
  const manifestScript = `<script id="${MANIFEST_SCRIPT_ID}" type="application/json">${escapeJsonForScript(JSON.stringify(manifest))}</script>`;

  // Emit the server's resolved route (params, searchParams, matched pattern) so
  // the client script can rebuild and hydrate the exact same tree. A JSON data
  // block, not an inline script: it never executes, so it needs no CSP nonce
  // and cached pages need no script hashes.
  const routeScript = pageDataScript('route', routeData ?? { params: {}, searchParams: {}, pattern: route.pattern });

  // A root layout that returns a full <html> document owns the document
  // head/body — hoist its <head> children into the real head and mount only
  // its body children, instead of nesting a second document in the root div.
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
  ${routeScript}
  ${extraScripts}
  <script type="module" src="${pledgeAssetUrl('/__pledge__/client.js')}"></script>
</body>
</html>`;
}

// --- Adapter implementation ---

export class ReactRendererAdapter implements RendererAdapter {
  readonly framework: Framework = 'react';
  readonly fileExtension = 'tsx';
  readonly handledExtensions = ['tsx', 'ts', 'jsx', 'js'] as const;

  async renderToString(ctx: RenderContext): Promise<string> {
    const { match, modules } = ctx;
    const pageModule = asPage(modules.get(match.route.filePath));
    if (!pageModule) throw new Error(`Page module not found: ${match.route.filePath}`);

    // Resolve metadata (layout → page inheritance)
    const pageMetadata = await resolveMetadata(pageModule, match.params);
    const tree = ctx.tree as RouteTree;
    const layouts = getLayoutChain(match, tree);
    let layoutMetadata: HeadMetadata = {};
    for (const layout of layouts) {
      const layoutModule = asLayout(modules.get(layout.filePath));
      if (layoutModule) {
        const meta = await resolveLayoutMetadata(layoutModule, match.params);
        layoutMetadata = mergeMetadata(layoutMetadata, meta);
      }
    }
    const metadata = mergeMetadata(layoutMetadata, pageMetadata);

    // Auto-inject OG/Twitter image URLs
    if (match.route.opengraphImageFilePath) {
      const ogImageUrl = `${match.route.pattern === '/' ? '' : match.route.pattern}/opengraph-image`;
      if (!metadata.openGraph) metadata.openGraph = {};
      if (!metadata.openGraph.images) metadata.openGraph.images = [];
      if (!metadata.openGraph.images.includes(ogImageUrl)) metadata.openGraph.images.push(ogImageUrl);
    }
    if (match.route.twitterImageFilePath) {
      const twImageUrl = `${match.route.pattern === '/' ? '' : match.route.pattern}/twitter-image`;
      if (!metadata.twitter) metadata.twitter = {};
      if (!metadata.twitter.images) metadata.twitter.images = [];
      if (!metadata.twitter.images.includes(twImageUrl)) metadata.twitter.images.push(twImageUrl);
    }

    const viewport = await resolveViewport(pageModule);
    const headHtml = await resolveHead(match.route, modules, metadata);

    const element = await buildElementTree(ctx);
    // An async page, layout or template (a server component, or a
    // definePage() with a loader) cannot be awaited by the synchronous
    // renderToString — it suspended and the request failed. Render it to
    // completion with the streaming renderer.
    const html = await renderTree(element, chainHasAsync(ctx), ctx.security?.cspNonce);
    const fullHtml = wrapHtml(html, match.route, metadata, headHtml, viewport, '', {
      params: match.params,
      searchParams: ctx.searchParams ?? {},
      pattern: match.route.pattern,
    });

    return fullHtml;
  }

  async renderToStream(ctx: RenderContext): Promise<string> {
    const { match, modules } = ctx;
    const pageModule = asPage(modules.get(match.route.filePath));
    if (!pageModule) throw new Error(`Page module not found: ${match.route.filePath}`);

    const metadata = await resolveMetadata(pageModule, match.params);
    const viewport = await resolveViewport(pageModule);
    const headHtml = await resolveHead(match.route, modules, metadata);
    const headTags = headHtml ?? renderHeadTags(metadata, match.route);

    const element = await buildElementTree(ctx);
    const routeData = {
      params: match.params,
      searchParams: ctx.searchParams ?? {},
      pattern: match.route.pattern,
    };

    return new Promise((resolve, reject) => {
      let html = '';
      let shellReady = false;
      let settled = false;
      // A redirect()/notFound()/HTTP error thrown inside a Suspense boundary
      // after the shell: this path buffers the whole document, so it can
      // still refuse to answer 200 with the loading/client-render fallback.
      let lateControlFlow: unknown;
      // Set below, once the render has started; read by settle() and the shell.
      const fallback: { timer?: ReturnType<typeof setTimeout> } = {};
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(fallback.timer);
        fn();
      };

      const { pipe, abort } = renderToPipeableStream(createElement(() => element as ReactNode), {
        // React stamps this nonce on its own emitted inline scripts (the
        // $RT timing + suspense-boundary scripts) — required by the strict
        // nonce CSP since applyScriptSecurity can't reach React's internals.
        nonce: ctx.security?.cspNonce,
        onShellReady() {
          if (settled) return;
          shellReady = true;
          clearTimeout(fallback.timer);
          const stream = new Writable({
            write(chunk, _encoding, callback) {
              html += chunk.toString();
              callback();
            },
          });
          pipe(stream);
          stream.on('finish', () => {
            if (lateControlFlow !== undefined) settle(() => reject(lateControlFlow));
            else settle(() => resolve(wrapHtml(html, match.route, metadata, headTags, viewport, '', routeData)));
          });
        },
        onShellError(error) { settle(() => reject(error)); },
        onError(error) {
          if (!shellReady) settle(() => reject(error));
          else if (isControlFlowError(error) && lateControlFlow === undefined) lateControlFlow = error;
        },
      });

      // Fallback: if streaming doesn't start in 5s, stop it and render the
      // document in one pass instead.
      fallback.timer = setTimeout(() => {
        if (shellReady || settled) return;
        settled = true;
        abort();
        renderTree(element, chainHasAsync(ctx), ctx.security?.cspNonce)
          .then((fallbackHtml) => resolve(wrapHtml(fallbackHtml, match.route, metadata, headTags, viewport, '', routeData)))
          .catch(reject);
      }, 5000);
    });
  }

  async renderToReadableStream(ctx: RenderContext): Promise<ReadableStream<Uint8Array>> {
    const { match, modules } = ctx;
    const pageModule = asPage(modules.get(match.route.filePath));
    if (!pageModule) throw new Error(`Page module not found: ${match.route.filePath}`);

    const metadata = await resolveMetadata(pageModule, match.params);
    const viewport = await resolveViewport(pageModule);
    const headHtml = await resolveHead(match.route, modules, metadata);
    const headTags = headHtml ?? renderHeadTags(metadata, match.route);
    const viewportTags = renderViewportTags(viewport);
    const manifest: PledgeManifest = { pledges: [] };

    const shellBefore = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${viewportTags || '<meta name="viewport" content="width=device-width, initial-scale=1.0" />'}
  ${headTags}
  <link rel="stylesheet" href="${pledgeAssetUrl('/__pledge__/client.css')}" />
</head>
<body>
  <div id="__pledge_root__">`;

  const shellAfter = applyScriptSecurity(`</div>
  <script id="${MANIFEST_SCRIPT_ID}" type="application/json">${escapeJsonForScript(JSON.stringify(manifest))}</script>
  ${pageDataScript('route', { params: match.params, searchParams: ctx.searchParams ?? {}, pattern: match.route.pattern })}
  <script type="module" src="${pledgeAssetUrl('/__pledge__/client.js')}"></script>
</body>
</html>`, ctx.security);

    const element = await buildElementTree(ctx);

    return new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
      let shellReady = false;
      // ROADMAP-2 goal 130: the shell goes out at onShellReady and each
      // Suspense boundary follows as it resolves; the envelope closes when
      // React ends its output (onAllReady fires before the last flush).
      const doc = progressiveDocument({
        before: (head) => (head ? shellBefore.replace('</head>', `${head}\n</head>`) : shellBefore),
        after: shellAfter,
      });
      const writable = new Writable({
        // No backpressure pauses: the ReadableStream queues for the client.
        highWaterMark: 1 << 30,
        write(chunk: Buffer, _encoding, callback) {
          doc.write(new Uint8Array(chunk));
          callback();
        },
        final(callback) {
          doc.end();
          callback();
        },
      });

      const { pipe } = renderToPipeableStream(createElement(() => element as ReactNode), {
        // See renderToStream — React nonces its own emitted inline scripts.
        nonce: ctx.security?.cspNonce,
        onShellReady() {
          shellReady = true;
          // pipe() flushes the shell synchronously; then hand out the stream.
          pipe(writable);
          doc.start();
          resolve(doc.stream);
        },
        onShellError(error) { reject(error); },
        onError(error) { if (!shellReady) reject(error); },
      });
      void pipe;
    });
  }

  async renderNotFound(ctx: RenderContext): Promise<string> {
    const { match, modules } = ctx;
    const tree = ctx.tree as RouteTree;
    const layouts = getLayoutChain(match, tree);
    let notFoundModule = asNotFound(modules.get(match.route.notFoundFilePath ?? ''));
    let notFoundRoute = match.route;

    if (!notFoundModule) {
      for (const layout of layouts) {
        if (layout.notFoundFilePath) {
          notFoundModule = asNotFound(modules.get(layout.notFoundFilePath));
          if (notFoundModule) {
            notFoundRoute = layout;
            break;
          }
        }
      }
    }

    let element: ReactNode;
    if (notFoundModule) {
      element = createElement(notFoundModule.default, {});
      // getLayoutChain() is root-first: wrap innermost (leaf) layout first so the root layout ends up outermost.
      for (const layout of [...layouts].reverse()) {
        const layoutModule = asLayout(modules.get(layout.filePath));
        if (layoutModule) {
          element = createElement(layoutModule.default, { children: element });
        }
      }
    } else {
      element = createElement('div', null, '404 - Page Not Found');
    }

    // An async layout (or not-found component) needs the async renderer.
    const anyAsync = isAsyncComponent(notFoundModule?.default)
      || (notFoundModule !== undefined && layouts.some((l) => isAsyncComponent(asLayout(modules.get(l.filePath))?.default)));
    const html = await renderTree(element, anyAsync, ctx.security?.cspNonce);
    return wrapHtml(html, notFoundRoute, { title: 'Not Found' });
  }

  async renderRSC(ctx: RenderContext): Promise<string> {
    // Real RSC: use react-server-dom-webpack/server to generate flight payload.
    // Only the import may fall back: a render error (and above all a
    // redirect()/notFound()/HTTP error) must reach the request handler, not
    // trigger a second render through the streaming path.
    let rscServer: typeof import('react-server-dom-webpack/server') | undefined;
    try {
      rscServer = await import('react-server-dom-webpack/server');
    } catch {
      rscServer = undefined;
    }

    if (rscServer) {
      if (typeof rscServer.renderToReadableStream === 'function') {
        const element = await buildElementTree(ctx);
        const flightStream = rscServer.renderToReadableStream(element);
        const reader = flightStream.getReader();
        const decoder = new TextDecoder();
        let flightData = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          flightData += decoder.decode(value, { stream: true });
        }

        // Wrap flight data in HTML shell with RSC bootstrap
        const { match, modules } = ctx;
        const pageModule = asPage(modules.get(match.route.filePath));
        if (!pageModule) throw new Error(`Page module not found: ${match.route.filePath}`);

        const metadata = await resolveMetadata(pageModule, match.params);
        const viewport = await resolveViewport(pageModule);
        const headHtml = await resolveHead(match.route, modules, metadata);

        // Also render the HTML for initial paint (SSR + RSC flight data)
        const htmlContent = await renderTree(element, chainHasAsync(ctx), ctx.security?.cspNonce);
        const clientRefs = escapeJsonForScript(JSON.stringify(this.extractClientReferences(ctx)));
        const serializedManifest = escapeJsonForScript(JSON.stringify(ctx.clientManifest ?? {}));

        // The flight payload is delivered exactly like renderRSCStream's chunks:
        // an inline script pushing a JS string literal. HTML-entity-escaping it
        // (the previous approach) corrupted the payload — script bodies are raw
        // text, so the client saw `&quot;` instead of `"`. `<` is emitted as
        // \u003c so data can never close the tag or open `<!--`.
        const flightLiteral = scriptSafeStringLiteral(flightData);
        const rscScripts = `<script${scriptSecurityAttrs(ctx.security)}>(self.__pledge_rsc_chunks__=self.__pledge_rsc_chunks__||[]).push(${flightLiteral});</script>
  <script id="__pledge_manifest__" type="application/json">${serializedManifest}</script>
  <script id="__pledge_client_refs__" type="application/json">${clientRefs}</script>
  <script type="module"${scriptSecurityAttrs(ctx.security, pledgeAssetUrl('/__pledge__/rsc-client.js'))} src="${pledgeAssetUrl('/__pledge__/rsc-client.js')}"></script>`;

        return wrapHtml(htmlContent, match.route, metadata, headHtml, viewport, rscScripts, {
          params: match.params,
          searchParams: ctx.searchParams ?? {},
          pattern: match.route.pattern,
        });
      }
    }

    // react-server-dom-webpack/server not available — fall back to
    // streaming SSR (not real RSC, but still works)
    return this.renderToStream(ctx);
  }

  async renderRSCStream(ctx: RenderContext): Promise<ReadableStream<Uint8Array>> {
    // True RSC streaming: emit the HTML shell for initial paint, then stream
    // the flight payload chunk-by-chunk as inline scripts so the client can
    // start reconstructing the RSC tree before the whole payload has arrived.
    // Falls back to regular SSR streaming if react-server-dom-webpack isn't available.
    let rscServer: typeof import('react-server-dom-webpack/server') | undefined;
    try {
      rscServer = await import('react-server-dom-webpack/server');
    } catch {
      rscServer = undefined;
    }

    if (!rscServer || typeof rscServer.renderToReadableStream !== 'function') {
      return this.renderToReadableStream(ctx);
    }

    const { match, modules } = ctx;
    const pageModule = asPage(modules.get(match.route.filePath));
    if (!pageModule) throw new Error(`Page module not found: ${match.route.filePath}`);

    const metadata = await resolveMetadata(pageModule, match.params);
    const viewport = await resolveViewport(pageModule);
    const headHtml = await resolveHead(match.route, modules, metadata);
    const headTags = headHtml ?? renderHeadTags(metadata, match.route);
    const viewportTags = renderViewportTags(viewport);
    const manifest: PledgeManifest = { pledges: [] };
    const serializedManifest = escapeJsonForScript(JSON.stringify(ctx.clientManifest ?? {}));
    const clientRefs = escapeJsonForScript(JSON.stringify(this.extractClientReferences(ctx)));

    const element = await buildElementTree(ctx);
    // Render the initial HTML for first paint. The flight stream (read below)
    // carries the data needed to reconcile a live RSC tree on the client.
    const rendered = await renderTree(element, chainHasAsync(ctx), ctx.security?.cspNonce);
    // Root layouts that render a full <html> document own head/body — hoist
    // the head children into the shell head, mount only the body children.
    const doc = splitDocumentMarkup(rendered);
    const htmlContent = doc ? doc.body : rendered;
    const flightStream = rscServer.renderToReadableStream(element);
    const flightReader = flightStream.getReader();
    const flightDecoder = new TextDecoder();
    const encoder = new TextEncoder();

    const shellBefore = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${viewportTags || '<meta name="viewport" content="width=device-width, initial-scale=1.0" />'}
  ${headTags}
  ${doc ? doc.head : ''}
  <link rel="stylesheet" href="${pledgeAssetUrl('/__pledge__/client.css')}" />
</head>
<body>
  <div id="__pledge_root__">${htmlContent}</div>
  <script id="${MANIFEST_SCRIPT_ID}" type="application/json">${escapeJsonForScript(JSON.stringify(manifest))}</script>
  <script id="__pledge_manifest__" type="application/json">${serializedManifest}</script>
  <script id="__pledge_client_refs__" type="application/json">${clientRefs}</script>
  ${pageDataScript('route', { params: match.params, searchParams: ctx.searchParams ?? {}, pattern: match.route.pattern })}
`;

    const shellAfter = `  <script type="module"${scriptSecurityAttrs(ctx.security, pledgeAssetUrl('/__pledge__/rsc-client.js'))} src="${pledgeAssetUrl('/__pledge__/rsc-client.js')}"></script>
</body>
</html>`;

    return new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(shellBefore));
        try {
          while (true) {
            const { done, value } = await flightReader.read();
            if (done) break;
            const chunkText = flightDecoder.decode(value, { stream: true });
            // Escape "</script" so a flight chunk can never prematurely close
            // the inline <script> tag it's embedded in.
            const escapedChunk = scriptSafeStringLiteral(chunkText);
            // These per-chunk inline scripts execute — they need the request's
            // CSP nonce to run under the strict script-src policy.
            controller.enqueue(
              encoder.encode(`  <script${scriptSecurityAttrs(ctx.security)}>(self.__pledge_rsc_chunks__=self.__pledge_rsc_chunks__||[]).push(${escapedChunk});</script>\n`),
            );
          }
        } catch (err) {
          controller.error(err);
          return;
        }
        controller.enqueue(encoder.encode(shellAfter));
        controller.close();
      },
    });
  }

  async prerenderStaticShell(ctx: RenderContext): Promise<string> {
    const { match, modules } = ctx;
    const pageModule = asPage(modules.get(match.route.filePath));
    if (!pageModule) throw new Error(`Page module not found: ${match.route.filePath}`);

    const metadata = await resolveMetadata(pageModule, match.params);
    const viewport = await resolveViewport(pageModule);
    const headHtml = await resolveHead(match.route, modules, metadata);
    const viewportTags = renderViewportTags(viewport);

    // Build element tree with empty params for prerender
    const element = await buildElementTree(ctx, true);

    return new Promise((resolve, reject) => {
      let html = '';
      const writable = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          html += chunk.toString('utf-8');
          callback();
        },
      });

      const { pipe } = renderToPipeableStream(createElement(() => element as ReactNode), {
        // See renderToStream — React nonces its own emitted inline scripts.
        nonce: ctx.security?.cspNonce,
        onShellReady() { pipe(writable); },
        onAllReady() {
          const manifest: PledgeManifest = { pledges: [] };
          const manifestScript = `<script id="${MANIFEST_SCRIPT_ID}" type="application/json">${escapeJsonForScript(JSON.stringify(manifest))}</script>`;
          const headTags = headHtml ?? renderHeadTags(metadata, match.route);

          resolve(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${viewportTags || '<meta name="viewport" content="width=device-width, initial-scale=1.0" />'}
  ${headTags}
  <link rel="stylesheet" href="${pledgeAssetUrl('/__pledge__/client.css')}" />
</head>
<body>
  <div id="__pledge_root__" data-ppr="1">${html}</div>
  ${manifestScript}
  ${pageDataScript('route', { params: {}, searchParams: {}, pattern: match.route.pattern })}
  <script type="module" src="${pledgeAssetUrl('/__pledge__/client.js')}"></script>
</body>
</html>`);
        },
        onShellError(error) { reject(error); },
        onError(error) { reject(error); },
      });
      void pipe;
    });
  }

  async renderDynamicHoles(ctx: RenderContext): Promise<ReadableStream<Uint8Array>> {
    // For PPR dynamic holes, we render the full page and extract the dynamic parts
    // In a full implementation, this would only render the Suspense boundaries
    return this.renderToReadableStream(ctx);
  }

  generateClientScript(options: ClientScriptOptions): string {
    const { rscEnabled } = options;
    // Bare specifiers — the dev importmap resolves them (esm.sh for React);
    // in production the client bundle is pre-bundled with React.
    const reactImport = 'react';
    const reactDomClientImport = 'react-dom/client';

    return `// PledgeStack React client hydration (auto-generated)
import { hydrateRoot } from '${reactDomClientImport}';
import { createElement } from '${reactImport}';
import { RouterProvider, Link, routes, resolveRouteElement, initPledgeHydration } from '/__pledge_router';

const root = document.getElementById('__pledge_root__');
if (root) {
  // Rebuild the SAME tree the server rendered (matched page + layout chain,
  // with the server's params) from the routes map and window.__PLEDGE_ROUTE__,
  // then hydrate it. Hydrating an empty tree discarded the entire SSR payload.
  // Page data arrives in JSON data blocks (no inline scripts); copy them onto
  // the window globals the router and app code read.
  for (const [id, key] of [['__pledge_route__', '__PLEDGE_ROUTE__'], ['__pledge_env__', '__PLEDGE_ENV__']]) {
    const el = document.getElementById(id);
    if (el) { try { window[key] = JSON.parse(el.textContent || 'null'); } catch {} }
  }
  const routeData = window.__PLEDGE_ROUTE__ || { pattern: window.location.pathname, params: {}, searchParams: {} };
  const tree = resolveRouteElement(routes, routeData);
  const app = createElement(RouterProvider, { children: tree });
  try {
    hydrateRoot(root, app, {
      onRecoverableError(error) {
        console.error('[pledgestack] React hydration recoverable error:', error);
      },
    });
  } catch (e) {
    console.error('[pledgestack] Hydration failed, falling back to client render:', e);
    const { createRoot } = await import('${reactDomClientImport}');
    const reactRoot = createRoot(root);
    reactRoot.render(app);
  }

  // Hydrate interactive pledge() islands embedded in the SSR output.
  try { initPledgeHydration(); } catch (e) { console.error('[pledgestack] pledge hydration failed:', e); }

  ${rscEnabled ? '// RSC mode: RSC client handles flight data hydration' : ''}
}

// Export Link for use in components
export { Link };
`;
  }

  generateRSCClientScript(_options: ClientScriptOptions): string {
    // Bare specifiers — resolved by the dev importmap (esm.sh for React);
    // in production the client bundle is pre-bundled with React.
    const reactImport = 'react';
    const reactDomClientImport = 'react-dom/client';

    return `// PledgeStack RSC client (auto-generated)
import { hydrateRoot } from '${reactDomClientImport}';
import { createElement } from '${reactImport}';

// RSC hydration: read the serialized RSC flight payload and hydrate.
// The payload arrives either as one blob (non-streaming renderRSC(), written
// to #__pledge_rsc_data__) or as progressively-pushed chunks (streaming
// renderRSCStream(), collected on self.__pledge_rsc_chunks__ as they arrive).
const rscDataEl = document.getElementById('__pledge_rsc_data__');
const manifestEl = document.getElementById('__pledge_manifest__');
const clientRefsEl = document.getElementById('__pledge_client_refs__');
const root = document.getElementById('__pledge_root__');
const streamedChunks = self.__pledge_rsc_chunks__;
const hasFlightData = Boolean(rscDataEl) || Array.isArray(streamedChunks);

if (root && hasFlightData) {
  try {
    const flightData = Array.isArray(streamedChunks)
      ? streamedChunks.join('')
      : (rscDataEl.textContent || '');
    const manifest = manifestEl ? JSON.parse(manifestEl.textContent || '{}') : {};
    const clientRefs = clientRefsEl ? JSON.parse(clientRefsEl.textContent || '[]') : [];

    // Use React's flight client to reconstruct the tree from the RSC payload
    const { createFromReadableStream } = await import('react-server-dom-webpack/client');

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(flightData));
        controller.close();
      },
    });

    const tree = await createFromReadableStream(stream, {
      moduleMap: manifest,
    });

    // Hydrate the root with the reconstructed RSC tree
    hydrateRoot(root, tree);
  } catch (e) {
    console.error('[pledgestack] RSC hydration error, falling back to SSR hydration:', e);
    // Fallback: regular SSR hydration — the DOM already has the rendered content
  }
}
`;
  }

  private extractClientReferences(ctx: RenderContext): unknown[] {
    if (!ctx.clientManifest) return [];
    return Object.entries(ctx.clientManifest).map(([moduleId, chunkPath]) => ({
      moduleId,
      exportName: 'default',
      chunkPath,
    }));
  }
}

// --- Auto-register on import ---

import { getRendererRegistry } from 'pledgestack-shared';
getRendererRegistry().register(new ReactRendererAdapter());
