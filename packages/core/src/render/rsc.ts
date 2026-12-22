import { renderToPipeableStream } from 'react-dom/server';
import { createElement, type ReactNode } from 'react';
import { Writable } from 'node:stream';
import type { RouteMatch, PledgeConfig, AnyGenericModule, RenderSecurity } from 'pledgestack-shared';
import { splitDocumentMarkup } from 'pledgestack-shared';
import type { PageModule, LayoutModule } from '../router/types';
import { getLayoutChain } from '../router/router';
import type { RouteTree } from '../router/types';
import { scriptSecurityAttrs, escapeJsonForScript, pledgeAssetUrl } from './security';
import { escapeHtmlShared } from './head-tags';

export interface RSCPayload {
  /** The serialized RSC tree as a string */
  tree: string;
  /** Module map for client-side resolution: moduleId -> chunkPath */
  moduleMap: Record<string, string>;
  /** Client component references that need to be loaded on the client */
  clientReferences: ClientReference[];
}

export interface ClientReference {
  /** Module ID in the client bundle */
  moduleId: string;
  /** Export name (e.g. 'default') */
  exportName: string;
  /** Chunk path for lazy loading */
  chunkPath: string;
}

export interface RSCContext {
  config: PledgeConfig;
  match: RouteMatch;
  tree: RouteTree;
  modules: Map<string, PageModule | LayoutModule>;
  /** Client reference manifest mapping server modules to client chunks */
  clientManifest?: Record<string, string>;
  /** Search params for the current request (Next.js 15 style page prop) */
  searchParams?: Record<string, string>;
  /** Per-request CSP nonce + SRI hashes stamped on emitted <script> tags */
  security?: RenderSecurity;
}

/**
 * Renders an RSC payload to a full HTML document with streaming.
 * Used for the initial server render with RSC support.
 *
 * Returns a ReadableStream that progressively sends HTML chunks
 * instead of buffering everything into a single string.
 *
 * Delegates to the active renderer adapter if initialized (framework-agnostic).
 * The React adapter uses real react-server-dom-webpack/server for flight payloads.
 * Falls back to the built-in React streaming SSR if no adapter is registered.
 */
export async function renderRSCToHTMLStream(ctx: RSCContext): Promise<ReadableStream<Uint8Array>> {
  // Try to use the renderer adapter (framework-agnostic path)
  try {
    const { getRenderer, isRendererInitialized } = await import('./renderer-manager');
    if (isRendererInitialized()) {
      const renderer = getRenderer();
      if (renderer.renderRSCStream) {
        return renderer.renderRSCStream({
          match: ctx.match,
          tree: ctx.tree,
          modules: ctx.modules as unknown as Map<string, AnyGenericModule>,
          searchParams: ctx.searchParams,
          siteUrl: ctx.config.siteUrl,
          rsc: ctx.config.rsc,
          clientManifest: ctx.clientManifest,
          security: ctx.security,
        });
      }
      return renderer.renderToReadableStream({
        match: ctx.match,
        tree: ctx.tree,
        modules: ctx.modules as unknown as Map<string, AnyGenericModule>,
        searchParams: ctx.searchParams,
        siteUrl: ctx.config.siteUrl,
        security: ctx.security,
      });
    }
  } catch {
    // Renderer not available — fall through to built-in React renderer
  }

  // Built-in React renderer (backward compatibility)
  const { match, tree, modules } = ctx;

  const pageModule = modules.get(match.route.filePath) as PageModule | undefined;
  if (!pageModule) {
    throw new Error(`Page module not found: ${match.route.filePath}`);
  }

  // Pass params and searchParams as props (Next.js 15 style)
  const searchParamsRecord = ctx.searchParams ?? {};
  let element: ReactNode = createElement(pageModule.default, {
    params: match.params,
    searchParams: searchParamsRecord,
  });

  const layouts = getLayoutChain(match, tree);
  // getLayoutChain() is root-first: wrap innermost (leaf) layout first so the root layout ends up outermost.
  for (const layout of [...layouts].reverse()) {
    const layoutModule = modules.get(layout.filePath) as LayoutModule | undefined;
    if (layoutModule) {
      element = createElement(layoutModule.default, { children: element });
    }
  }

  const encoder = new TextEncoder();
  const shellBefore = `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n  <title>${escapeHtmlShared(match.route.metadata?.title ?? 'PledgeStack App')}</title>\n  <link rel="stylesheet" href="${pledgeAssetUrl('/__pledge__/client.css')}" />\n</head>\n<body>\n  <div id="__pledge_root__">`;

  const clientRefs = escapeJsonForScript(JSON.stringify(extractClientReferences(ctx)));
  const serializedManifest = escapeJsonForScript(JSON.stringify(ctx.clientManifest ?? {}));
  const clientJsUrl = pledgeAssetUrl('/__pledge__/client.js');
  const rscClientJsUrl = pledgeAssetUrl('/__pledge__/rsc-client.js');

  const shellAfter = `</div>\n  <script id="__pledge_rsc_data__" type="application/json">${clientRefs}</script>\n  <script id="__pledge_manifest__" type="application/json">${serializedManifest}</script>\n  <script type="module"${scriptSecurityAttrs(ctx.security, clientJsUrl)} src="${clientJsUrl}"></script>\n  <script type="module"${scriptSecurityAttrs(ctx.security, rscClientJsUrl)} src="${rscClientJsUrl}"></script>\n</body>\n</html>`;

  return new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
    let shellReady = false;
    let resolved = false;
    const chunks: Buffer[] = [];
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

    const writable = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        if (streamController) {
          streamController.enqueue(new Uint8Array(chunk));
        } else {
          chunks.push(chunk);
        }
        callback();
      },
    });

    const { pipe } = renderToPipeableStream(createElement(() => element), {
      // React stamps this nonce on its own emitted inline scripts ($RT
      // timing + suspense-boundary scripts) — required by the strict CSP.
      nonce: ctx.security?.cspNonce,
      bootstrapModules: getBootstrapModules(ctx),
      onShellReady() {
        shellReady = true;
        pipe(writable);
      },
      onAllReady() {
        if (resolved) return;
        resolved = true;

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
            const content = Buffer.concat(chunks).toString('utf-8');
            // Root layouts that render a full <html> document — hoist the head
            // children into the shell head, mount only the body children.
            const doc = splitDocumentMarkup(content);
            controller.enqueue(encoder.encode(
              doc ? shellBefore.replace('</head>', `${doc.head}\n</head>`) : shellBefore,
            ));
            controller.enqueue(encoder.encode(doc ? doc.body : content));
            controller.enqueue(encoder.encode(shellAfter));
            controller.close();
          },
        });
        resolve(stream);
      },
      onShellError(error) {
        reject(error);
      },
      onError(error) {
        if (!shellReady) reject(error);
      },
    });
    void pipe;
  });
}

/**
 * Backward-compatible wrapper that buffers the streaming RSC render into a string.
 * Prefer renderRSCToHTMLStream for true streaming.
 *
 * Delegates to the active renderer adapter's renderRSC if available (React only).
 */
export async function renderRSCToHTML(ctx: RSCContext): Promise<string> {
  // Try to use the renderer adapter's renderRSC (React only — produces real flight payload)
  try {
    const { getRenderer, isRendererInitialized } = await import('./renderer-manager');
    if (isRendererInitialized()) {
      const renderer = getRenderer();
      if (renderer.renderRSC) {
        return renderer.renderRSC({
          match: ctx.match,
          tree: ctx.tree,
          modules: ctx.modules as unknown as Map<string, AnyGenericModule>,
          searchParams: ctx.searchParams,
          siteUrl: ctx.config.siteUrl,
          rsc: ctx.config.rsc,
          clientManifest: ctx.clientManifest,
          security: ctx.security,
        });
      }
    }
  } catch {
    // Renderer not available — fall through to built-in
  }

  // Built-in: buffer the streaming render
  const stream = await renderRSCToHTMLStream(ctx);
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let html = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    html += decoder.decode(value, { stream: true });
  }
  return html;
}

/**
 * Gets the bootstrap module paths for client hydration.
 */
function getBootstrapModules(ctx: RSCContext): string[] {
  const mods: string[] = [pledgeAssetUrl('/__pledge__/client.js')];
  if (ctx.config.rsc) {
    mods.push(pledgeAssetUrl('/__pledge__/rsc-client.js'));
  }
  return mods;
}

/**
 * Extracts client component references from the module map.
 */
function extractClientReferences(ctx: RSCContext): ClientReference[] {
  const refs: ClientReference[] = [];
  if (ctx.clientManifest) {
    for (const [moduleId, chunkPath] of Object.entries(ctx.clientManifest)) {
      refs.push({ moduleId, exportName: 'default', chunkPath });
    }
  }
  return refs;
}

/**
 * Deserializes an RSC payload on the client side.
 * Reconstructs the React tree from the serialized stream data.
 */
export async function hydrateRSC(payload: RSCPayload): Promise<ReactNode> {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload.tree));
      controller.close();
    },
  });

  try {
    const mod = await import('react-server-dom-webpack/client') as { createFromReadableStream?: (s: ReadableStream<Uint8Array>) => Promise<ReactNode> };
    if (mod.createFromReadableStream) {
      return (mod as { createFromReadableStream: (s: ReadableStream<Uint8Array>) => Promise<ReactNode> }).createFromReadableStream(stream);
    }
  } catch {
    // Module not available in this environment
  }

  throw new Error('react-server-dom-webpack/client is not available. Ensure the client bundle includes RSC support.');
}
