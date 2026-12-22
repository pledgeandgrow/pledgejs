/**
 * The renderer adapter for `render: 'html'`: pages, layouts, templates, the
 * head file and not-found pages render through `renderToHtml()`. React is
 * not used for any of them; it runs only inside sprouts.
 *
 * `pledgestack-core`'s `initRenderer()` loads this module (by a computed
 * specifier, so core has no compile-time dependency on it) and calls
 * `createHtmlRenderer()`.
 */
import {
  getLayoutChain,
  isControlFlowError,
  mergeHeadMetadata,
  pledgeAssetUrl,
  renderMetadataHeadTags,
  renderViewportMetaTags,
  splitDocumentMarkup,
  type AnyGenericModule,
  type ClientScriptOptions,
  type HeadMetadata,
  type RenderContext,
  type RendererAdapter,
  type ResolvedRoute,
  type RouteTree,
  type SproutInfo,
  type Viewport,
} from 'pledgestack-shared';
import { createNode, type Child, type Component } from './node';
import { renderToHtml } from './render';

interface MetadataModule {
  metadata?: HeadMetadata;
  generateMetadata?: (params: Record<string, string>) => HeadMetadata | Promise<HeadMetadata>;
  viewport?: Viewport;
  generateViewport?: () => Viewport | Promise<Viewport>;
}
type PageModule = MetadataModule & { default?: Component<{ params: Record<string, string>; searchParams: Record<string, string> }> };
type WrapperModule = MetadataModule & { default?: Component<{ children: Child }> };
type PlainModule = { default?: Component<Record<string, never>> };
type ErrorPageModule = { default?: Component<{ error: Error }> };

function component<M extends { default?: unknown }>(modules: Map<string, AnyGenericModule>, file: string | undefined): M | undefined {
  if (!file) return undefined;
  const mod = modules.get(file) as M | undefined;
  return typeof mod?.default === 'function' ? mod : undefined;
}

async function metadataOf(mod: MetadataModule | undefined, params: Record<string, string>): Promise<HeadMetadata> {
  if (!mod) return {};
  if (mod.generateMetadata) return mod.generateMetadata(params);
  return mod.metadata ?? {};
}

async function viewportOf(mod: MetadataModule | undefined): Promise<Viewport | undefined> {
  if (!mod) return undefined;
  if (mod.generateViewport) return mod.generateViewport();
  return mod.viewport;
}

function addSocialImages(metadata: HeadMetadata, route: ResolvedRoute): void {
  const base = route.pattern === '/' ? '' : route.pattern;
  if (route.opengraphImageFilePath) {
    const url = `${base}/opengraph-image`;
    metadata.openGraph = { ...metadata.openGraph, images: [...new Set([...(metadata.openGraph?.images ?? []), url])] };
  }
  if (route.twitterImageFilePath) {
    const url = `${base}/twitter-image`;
    metadata.twitter = { ...metadata.twitter, images: [...new Set([...(metadata.twitter?.images ?? []), url])] };
  }
}

/** The route's own error file, else the nearest layout's, with the layouts that stay around it. */
function errorPageFor(
  route: ResolvedRoute,
  layouts: ResolvedRoute[],
  modules: Map<string, AnyGenericModule>,
): { mod: ErrorPageModule; layouts: ResolvedRoute[]; file: string } | undefined {
  const own = component<ErrorPageModule>(modules, route.errorFilePath);
  if (own && route.errorFilePath) return { mod: own, layouts, file: route.errorFilePath };
  for (let i = layouts.length - 1; i >= 0; i--) {
    const file = layouts[i].errorFilePath;
    const mod = component<ErrorPageModule>(modules, file);
    if (mod && file) return { mod, layouts: layouts.slice(0, i + 1), file };
  }
  return undefined;
}

/** Wraps `inner` in the template and layout files of `layouts` (root-first), innermost first. */
function wrapInLayouts(inner: Child, layouts: ResolvedRoute[], modules: Map<string, AnyGenericModule>): Child {
  let node = inner;
  for (const layout of [...layouts].reverse()) {
    const template = component<WrapperModule>(modules, layout.templateFilePath);
    if (template) node = createNode(template.default as Component<never>, { children: node });
    const mod = component<WrapperModule>(modules, layout.filePath);
    if (mod) node = createNode(mod.default as Component<never>, { children: node });
  }
  return node;
}

export interface HtmlDocumentParts {
  body: string;
  headTags: string;
  viewport?: Viewport;
  /** Sprouts rendered on the page: when empty, the page ships no JavaScript. */
  sprouts: SproutInfo[];
  lang?: string;
}

/** The full document. The generic client tag is what the server swaps for the page's own sprout entries. */
export function htmlDocument(parts: HtmlDocumentParts): string {
  const doc = splitDocumentMarkup(parts.body);
  const head = doc ? `${parts.headTags}\n  ${doc.head}` : parts.headTags;
  const body = doc ? doc.body : parts.body;
  const viewport = renderViewportMetaTags(parts.viewport) || '<meta name="viewport" content="width=device-width, initial-scale=1" />';
  const script = parts.sprouts.length ? `\n  <script type="module" src="${pledgeAssetUrl('/__pledge__/client.js')}"></script>` : '';
  return `<!DOCTYPE html>
<html lang="${parts.lang ?? 'en'}">
<head>
  <meta charset="UTF-8" />
  ${viewport}
  ${head}
  <link rel="stylesheet" href="${pledgeAssetUrl('/__pledge__/client.css')}" />
</head>
<body>
  <div id="__pledge_root__">${body}</div>${script}
</body>
</html>`;
}

export class HtmlRendererAdapter implements RendererAdapter {
  readonly framework = 'react' as const;
  /** Distinguishes this adapter from the React one (`framework` is React for both: sprouts use it). */
  readonly renderMode = 'html' as const;
  readonly fileExtension = 'tsx';
  readonly handledExtensions = ['tsx', 'ts', 'jsx', 'js'] as const;

  async renderToString(ctx: RenderContext): Promise<string> {
    const { match, modules } = ctx;
    const route = match.route;
    const page = component<PageModule>(modules, route.filePath);
    if (!page) throw new Error(`Page module not found (or has no default export): ${route.filePath}`);
    const layouts = getLayoutChain(match, ctx.tree as RouteTree);

    let metadata: HeadMetadata = {};
    for (const layout of layouts) {
      metadata = mergeHeadMetadata(metadata, await metadataOf(modules.get(layout.filePath) as MetadataModule | undefined, match.params));
    }
    metadata = mergeHeadMetadata(metadata, await metadataOf(page, match.params));
    let viewport: Viewport | undefined;
    for (const mod of [...layouts.map((l) => modules.get(l.filePath) as MetadataModule | undefined), page]) {
      const own = await viewportOf(mod);
      if (own) viewport = { ...viewport, ...own };
    }
    addSocialImages(metadata, route);

    let node: Child = createNode(page.default as Component<never>, { params: match.params, searchParams: ctx.searchParams ?? {} });
    const template = component<WrapperModule>(modules, route.templateFilePath);
    if (template) node = createNode(template.default as Component<never>, { children: node });
    node = wrapInLayouts(node, layouts, modules);

    // Each render collects into its own array: siblings of the failing
    // component may still be resolving (and reporting sprouts) after the
    // first render rejects, and must not land on the error page.
    const pageSprouts: SproutInfo[] = [];
    let sprouts: SproutInfo[] = pageSprouts;
    let body: string;
    try {
      body = await renderToHtml(node, { onSprout: (s) => pageSprouts.push(s) });
    } catch (err) {
      // redirect(), notFound() and HTTP errors are answers, not failures:
      // they go to the request handler (3xx/404/4xx), never to error.tsx.
      if (isControlFlowError(err)) throw err;
      // The nearest error.tsx replaces the failed segment, inside the layouts
      // above it. Without one the error reaches the server's 500 handling.
      const fallback = errorPageFor(route, layouts, modules);
      if (!fallback) throw err;
      const error = err instanceof Error ? err : new Error(String(err));
      console.error(`[pledgestack] ${route.pattern} failed to render; showing ${fallback.file}:`, error);
      const errorSprouts: SproutInfo[] = [];
      sprouts = errorSprouts;
      const inner = createNode(fallback.mod.default as Component<never>, { error });
      body = await renderToHtml(wrapInLayouts(inner, fallback.layouts, modules), { onSprout: (s) => errorSprouts.push(s) });
    }
    return htmlDocument({ body, headTags: await this.headTags(route, modules, metadata), viewport, sprouts });
  }

  /** No incremental streaming yet (phase 2): the document is rendered, then sent. */
  async renderToStream(ctx: RenderContext): Promise<string> {
    return this.renderToString(ctx);
  }

  async renderToReadableStream(ctx: RenderContext): Promise<ReadableStream<Uint8Array>> {
    const html = await this.renderToString(ctx);
    const bytes = new TextEncoder().encode(html);
    return new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  }

  async renderNotFound(ctx: RenderContext): Promise<string> {
    const { match, modules } = ctx;
    const layouts = getLayoutChain(match, ctx.tree as RouteTree);
    let notFound = component<PlainModule>(modules, match.route.notFoundFilePath);
    let route = match.route;
    if (!notFound) {
      for (const layout of [...layouts].reverse()) {
        notFound = component<PlainModule>(modules, layout.notFoundFilePath);
        if (notFound) {
          route = layout;
          break;
        }
      }
    }
    const sprouts: SproutInfo[] = [];
    const inner: Child = notFound ? createNode(notFound.default as Component<never>, {}) : createNode('h1', { children: '404 - Page Not Found' });
    const body = await renderToHtml(wrapInLayouts(inner, layouts, modules), { onSprout: (s) => sprouts.push(s) });
    return htmlDocument({ body, headTags: renderMetadataHeadTags({ title: 'Not Found', robots: 'noindex' }, route), sprouts });
  }

  /** Pages load their sprouts' own entries; there is no whole-page hydration script. */
  generateClientScript(_options: ClientScriptOptions): string {
    return '';
  }

  private async headTags(route: ResolvedRoute, modules: Map<string, AnyGenericModule>, metadata: HeadMetadata): Promise<string> {
    const head = component<PlainModule>(modules, route.headFilePath);
    if (head) return renderToHtml(createNode(head.default as Component<never>, {}));
    return renderMetadataHeadTags(metadata, route);
  }
}

export function createHtmlRenderer(): HtmlRendererAdapter {
  return new HtmlRendererAdapter();
}
