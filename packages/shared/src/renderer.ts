/**
 * Renderer abstraction layer.
 *
 * PledgeStack renders with React only (VISION.md). The adapter interface
 * stays as the seam between core routing/caching and the React renderer
 * (pledgestack-renderer-react); it is not a multi-framework plugin point.
 */

import type { ResolvedRoute, Viewport, RouteMatch, MiddlewareResult } from './types';

// Intentionally using the global (DOM lib) `ReadableStream`, not the one from
// `node:stream/web` — every renderer adapter constructs/consumes streams via
// the standard Web Streams API (`new ReadableStream()`, `.getReader()`, etc.),
// and Node's `stream/web` type declarations lag behind lib.dom.d.ts (missing
// `values`/`Symbol.asyncIterator`), which made every implementer of this
// interface fail to type-check against it.

/**
 * The UI framework. React is the only one: Vue/Solid/Svelte adapters and the
 * PSX `'pledge'` (React + Rust backend) mode were removed in 0.3.
 */
export type Framework = 'react';

/**
 * Generic module types — framework-agnostic representations of route modules.
 * Each renderer adapter is responsible for interpreting these.
 */
export interface GenericPageModule {
  default: unknown;
  metadata?: Record<string, unknown>;
  viewport?: Viewport;
  generateStaticParams?: () => Promise<Record<string, string>[]>;
  generateMetadata?: (params: Record<string, string>) => Promise<HeadMetadata> | HeadMetadata;
  generateViewport?: () => Promise<Viewport> | Viewport;
  revalidate?: number;
  dynamic?: 'auto' | 'force-dynamic' | 'force-static' | 'error';
  dynamicParams?: boolean;
}

export interface GenericLayoutModule {
  default: unknown;
  metadata?: HeadMetadata;
  generateMetadata?: (params: Record<string, string>) => Promise<HeadMetadata> | HeadMetadata;
  viewport?: Viewport;
}

export interface GenericLoadingModule {
  default: unknown;
}

export interface GenericErrorModule {
  default: unknown;
}

export interface GenericNotFoundModule {
  default: unknown;
}

export interface GenericHeadModule {
  default: unknown;
}

export interface GenericTemplateModule {
  default: unknown;
}

export interface GenericRouteHandlerModule {
  GET?: (req: Request) => Promise<Response> | Response;
  POST?: (req: Request) => Promise<Response> | Response;
  PUT?: (req: Request) => Promise<Response> | Response;
  DELETE?: (req: Request) => Promise<Response> | Response;
  PATCH?: (req: Request) => Promise<Response> | Response;
  runtime?: 'node' | 'edge';
}

export interface GenericMiddlewareModule {
  default: (req: Request) => Promise<MiddlewareResult> | MiddlewareResult;
  matcher?: Array<string | { regex: string }>;
}

export type AnyGenericModule =
  | GenericPageModule
  | GenericLayoutModule
  | GenericLoadingModule
  | GenericErrorModule
  | GenericNotFoundModule
  | GenericHeadModule
  | GenericTemplateModule
  | GenericRouteHandlerModule
  | GenericMiddlewareModule;

export interface HeadMetadata {
  title?: string;
  description?: string;
  keywords?: string[];
  openGraph?: {
    title?: string;
    description?: string;
    images?: string[];
    url?: string;
    type?: string;
    siteName?: string;
  };
  twitter?: {
    card?: string;
    title?: string;
    description?: string;
    images?: string[];
    site?: string;
    creator?: string;
  };
  robots?: string;
  themeColor?: string;
  alternates?: { canonical?: string };
  icons?: { icon?: string; apple?: string; favicon?: string };
  structuredData?: Record<string, unknown> | Record<string, unknown>[];
  other?: Record<string, string>;
  /** When the page's content last changed (ISO date): the sitemap's `lastmod`. */
  lastModified?: string;
}

// MiddlewareResult is defined in ./types and re-exported via index.ts

/**
 * Context passed to renderer methods.
 */
export interface RenderContext {
  /** The matched route */
  match: RouteMatch;
  /** The route tree */
  tree: RouteTree;
  /** All loaded modules for this route (file path -> module) */
  modules: Map<string, AnyGenericModule>;
  /** Search params for the current request */
  searchParams?: Record<string, string>;
  /** The site's public address (`siteUrl` in the config), for absolute URLs in the head. */
  siteUrl?: string;
  /** Whether RSC is enabled (React only) */
  rsc?: boolean;
  /** Client manifest for RSC (React only) */
  clientManifest?: Record<string, string>;
  /**
   * Per-request security context — CSP nonce + SRI hashes. Renderer adapters
   * stamp these on the <script> tags they emit (see applyScriptSecurity in
   * ./render-security). Streamed output can't be post-processed, so adapters
   * MUST stamp their streamed shell/script tags when this is set.
   */
  security?: import('./types').RenderSecurity;
}

/**
 * Result of a string render (SSR/SSG).
 */
export interface RenderResult {
  /** The rendered HTML body content (without shell) */
  html: string;
  /** Resolved metadata */
  metadata: HeadMetadata;
  /** Resolved viewport */
  viewport?: Viewport;
  /** Head HTML (from head.tsx or generated) */
  headHtml?: string;
}

/**
 * The renderer adapter interface — implemented by each framework adapter.
 *
 * This is the core abstraction that makes PledgeStack framework-agnostic.
 * The server handler calls these methods without knowing which framework
 * is being used.
 */
export interface RendererAdapter {
  /** Framework name */
  readonly framework: Framework;

  /** Render a page to an HTML string (SSR/SSG) */
  renderToString(ctx: RenderContext): Promise<string>;

  /** Render a page to a streaming HTML string (buffered, but uses streaming internally) */
  renderToStream(ctx: RenderContext): Promise<string>;

  /** Render a page to a Web ReadableStream (true streaming) */
  renderToReadableStream(ctx: RenderContext): Promise<ReadableStream<Uint8Array>>;

  /** Render the not-found page */
  renderNotFound(ctx: RenderContext): Promise<string>;

  /** Render one component with its props, without layouts (`global-error.tsx`). */
  renderComponent?(component: unknown, props: object): Promise<string>;

  /** Render RSC payload to HTML (React only — other frameworks throw or fall back to SSR) */
  renderRSC?(ctx: RenderContext): Promise<string>;

  /** Render RSC payload as a streaming response (React only) */
  renderRSCStream?(ctx: RenderContext): Promise<ReadableStream<Uint8Array>>;

  /** Prerender the static shell for PPR */
  prerenderStaticShell?(ctx: RenderContext): Promise<string>;

  /** Render dynamic holes for PPR */
  renderDynamicHoles?(ctx: RenderContext): Promise<ReadableStream<Uint8Array>>;

  /** Generate the client hydration script */
  generateClientScript(options: ClientScriptOptions): string;

  /** Generate the RSC client script (React only) */
  generateRSCClientScript?(options: ClientScriptOptions): string;

  /** File extension for page/layout files ('tsx') */
  readonly fileExtension: string;

  /** File extensions that this renderer can handle */
  readonly handledExtensions: readonly string[];
}

export interface ClientScriptOptions {
  /** Whether in dev mode */
  isDev: boolean;
  /** PledgePack dev server port (for module proxying) */
  pledgepackPort?: number;
  /** Whether RSC is enabled */
  rscEnabled: boolean;
}

/**
 * Registry of renderer adapters — maps framework name to adapter.
 */
export class RendererRegistry {
  private adapters = new Map<Framework, RendererAdapter>();
  private defaultFramework: Framework = 'react';

  /** Register a renderer adapter */
  register(adapter: RendererAdapter): void {
    this.adapters.set(adapter.framework, adapter);
  }

  /** Get the adapter for a framework */
  get(framework: Framework): RendererAdapter | undefined {
    return this.adapters.get(framework);
  }

  /** Get the default adapter */
  getDefault(): RendererAdapter | undefined {
    return this.adapters.get(this.defaultFramework);
  }

  /** Set the default framework */
  setDefault(framework: Framework): void {
    if (!this.adapters.has(framework)) {
      throw new Error(`Renderer adapter for "${framework}" is not registered`);
    }
    this.defaultFramework = framework;
  }

  /** List registered frameworks */
  list(): Framework[] {
    return [...this.adapters.keys()];
  }
}

/**
 * Global renderer registry singleton — keyed on `globalThis`, not module
 * state. The published CLI bundles its own inlined copy of this module via
 * esbuild while renderer adapters are loaded at runtime from node_modules;
 * a module-level singleton would give each copy its own registry, so
 * adapters would register into a registry `initRenderer` never sees.
 */
const REGISTRY_KEY = '__pledgestack_renderer_registry__';

interface RendererRegistryGlobal {
  [REGISTRY_KEY]?: RendererRegistry;
}

/** Get the global renderer registry */
export function getRendererRegistry(): RendererRegistry {
  const g = globalThis as RendererRegistryGlobal;
  if (!g[REGISTRY_KEY]) {
    g[REGISTRY_KEY] = new RendererRegistry();
  }
  return g[REGISTRY_KEY];
}

/** Reset the global renderer registry (for testing) */
export function resetRendererRegistry(): void {
  delete (globalThis as RendererRegistryGlobal)[REGISTRY_KEY];
}

// --- Shared route tree types and layout chain ---

/**
 * A node in the route tree. Framework-agnostic — built by the core router.
 */
export interface RouteTreeNode {
  pattern: string;
  segment: string;
  children: RouteTreeNode[];
  route?: ResolvedRoute;
  layouts: ResolvedRoute[];
  slots?: Record<string, RouteTreeNode>;
}

/**
 * The route tree. Framework-agnostic — built by the core router.
 */
export interface RouteTree {
  root: RouteTreeNode;
}

/**
 * Gets the chain of layouts for a matched route, from outermost to innermost.
 * Walks the route tree to collect layouts at each path segment.
 *
 * This is shared across all renderer adapters — the route tree structure
 * is framework-agnostic.
 */
export function getLayoutChain(match: RouteMatch, tree: unknown): ResolvedRoute[] {
  if (!tree || typeof tree !== 'object') return [];
  const t = tree as RouteTree;
  if (!t?.root) return [];

  // The tree is keyed by the same path (`routeTreePath`), so every step is an
  // exact segment match: `(shop)` only ever leads to `(shop)`'s layouts.
  let node: RouteTreeNode = t.root;
  const layouts: ResolvedRoute[] = [...node.layouts];
  for (const segment of routeTreePath(match.route)) {
    const child = node.children.find((c: RouteTreeNode) => c.segment === segment);
    if (!child) break;
    layouts.push(...child.layouts);
    node = child;
  }
  return layouts;
}

/**
 * The segments a route sits under in the layout tree: its source directory
 * (route groups included) when known, its URL pattern otherwise.
 */
export function routeTreePath(route: ResolvedRoute): string[] {
  return (route.dir ?? route.pattern).split('/').filter(Boolean);
}

/**
 * Splits a rendered `<html>` document element into its head and body children.
 *
 * Root layouts may return a full document (`<html><head>…</head><body>…</body></html>`,
 * Next.js-style). Rendering that inside the shell's #__pledge_root__ div would
 * produce a nested document — invalid HTML whose <head> children (styles,
 * meta) some parsers drop. Callers hoist `head` into the real <head> and use
 * `body` as the root content instead. Returns null when the rendered output
 * isn't a document element.
 */
export function splitDocumentMarkup(content: string): { head: string; body: string } | null {
  const doc = content.match(
    /^\s*(?:<!doctype[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<html[^>]*>([\s\S]*)<\/html>\s*(?:<!--[\s\S]*?-->\s*)*$/i,
  );
  if (doc) {
    const inner = doc[1];
    let head = inner.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
    const bodyMatch = inner.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    let body = bodyMatch ? bodyMatch[1] : inner.replace(/<head[^>]*>[\s\S]*?<\/head>/i, '');
    // renderToPipeableStream emits the real document AND demotes the same
    // document-shaped tree to comments inside suspense content:
    //   <body><!--$--><!--html--><!--head--><!--body--><nav>…
    // Strip the nested demoted markers from the extracted body as well.
    const demoted = stripDocumentMarkers(body);
    if (demoted) {
      head = `${head}\n${demoted.head}`.trim();
      body = demoted.body;
    }
    return { head, body };
  }

  // A document-shaped tree rendered entirely inside a suspense boundary /
  // non-document context is emitted as comment markers only:
  //   <!--$--><!--html--><!--head-->(unfloated head children)<!--body-->(body)
  // (Floatable head children — <style>/<title>/<meta> — are hoisted into the
  // real document head by React itself.) Strip the markers and hoist any
  // leftover head children alongside the real head, mirroring the real-tags
  // form above so hydration sees the same unwrapped tree on every path.
  return stripDocumentMarkers(content);
}

/**
 * Strips React's demoted document markers — `<!--html--><!--head-->…<!--body-->` —
 * from content, hoisting any non-floated head children out for the real head.
 * Suspense anchors (`<!--$-->`/`<!--/$-->`) are preserved; hydration needs them.
 */
function stripDocumentMarkers(content: string): { head: string; body: string } | null {
  const marker = content.match(/^([\s\S]*?)<!--html-->[\s\S]*?<!--head-->([\s\S]*?)<!--body-->([\s\S]*)$/i);
  if (!marker) return null;
  const body = (marker[1] + marker[3]).replace(/<!--\/?(?:html|head|body)-->/gi, '');
  return { head: marker[2].trim(), body };
}

/**
 * A streamed HTML response around React's progressive output (ROADMAP-2
 * goal 130): the framework envelope and the shell go out as soon as the
 * shell is ready, each Suspense boundary follows as it resolves, and the
 * closing envelope is written when React ends its output — not at
 * `onAllReady`, which fires before React flushes the last boundaries.
 *
 * Usage: pipe React into a sink that calls `write()`; call `start()` right
 * after `pipe()` in `onShellReady` (the shell has been written by then) and
 * `end()` when React ends the destination.
 */
export interface ProgressiveDocument {
  readonly stream: ReadableStream<Uint8Array>;
  write(chunk: Uint8Array | string): void;
  start(): void;
  end(): void;
}

const REAL_DOC_START = /^\s*(?:<!doctype[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<html[^>]*>/i;
const DOC_TAIL_HOLD = 64;

export function progressiveDocument(envelope: { before: (extraHead: string) => string; after: string }): ProgressiveDocument {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let shell = '';
  let started = false;
  let ended = false;
  // A root layout that renders <html>: React ends with </body></html>, which
  // the envelope already writes, so the last bytes are held back and trimmed.
  let stripTail = false;
  let tail = '';
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const emit = (s: string) => {
    if (s && controller) controller.enqueue(encoder.encode(s));
  };
  const text = (chunk: Uint8Array | string) => (typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
  return {
    stream,
    write(chunk) {
      if (ended) return;
      const s = text(chunk);
      if (!started) {
        shell += s;
        return;
      }
      if (!stripTail) {
        emit(s);
        return;
      }
      tail += s;
      if (tail.length > DOC_TAIL_HOLD) {
        emit(tail.slice(0, tail.length - DOC_TAIL_HOLD));
        tail = tail.slice(tail.length - DOC_TAIL_HOLD);
      }
    },
    start() {
      if (started) return;
      started = true;
      let head = '';
      let body = shell;
      const real = REAL_DOC_START.exec(shell);
      if (real) {
        stripTail = true;
        const rest = shell.slice(real[0].length);
        head = rest.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
        const open = /<body[^>]*>/i.exec(rest);
        body = open ? rest.slice(open.index + open[0].length) : rest.replace(/<head[^>]*>[\s\S]*?<\/head>/i, '');
        const demoted = stripDocumentMarkers(body);
        if (demoted) {
          head = `${head}\n${demoted.head}`.trim();
          body = demoted.body;
        }
      } else {
        const doc = splitDocumentMarkup(shell);
        if (doc) {
          head = doc.head;
          body = doc.body;
        }
      }
      shell = '';
      emit(envelope.before(head));
      if (stripTail) {
        tail = body;
        if (tail.length > DOC_TAIL_HOLD) {
          emit(tail.slice(0, tail.length - DOC_TAIL_HOLD));
          tail = tail.slice(tail.length - DOC_TAIL_HOLD);
        }
      } else {
        emit(body);
      }
    },
    end() {
      if (ended) return;
      if (!started) this.start();
      ended = true;
      if (stripTail) emit(tail.replace(/<\/body>\s*<\/html>\s*$/i, ''));
      emit(envelope.after);
      controller?.close();
    },
  };
}
