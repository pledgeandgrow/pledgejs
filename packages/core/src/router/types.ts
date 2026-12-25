import type { ReactNode, ComponentType } from 'react';
import type { ResolvedRoute, Viewport } from 'pledgestack-shared';

export interface RouteTreeNode {
  pattern: string;
  segment: string;
  children: RouteTreeNode[];
  route?: ResolvedRoute;
  layouts: ResolvedRoute[];
  /** Parallel route slots: slotName -> child node */
  slots?: Record<string, RouteTreeNode>;
}

export interface RouteTree {
  root: RouteTreeNode;
}

export interface PageModule {
  default: ComponentType<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
  viewport?: Viewport;
  generateStaticParams?: () => Promise<Record<string, string>[]>;
  generateMetadata?: (params: Record<string, string>) => Promise<HeadMetadata> | HeadMetadata;
  generateViewport?: () => Promise<Viewport> | Viewport;
  revalidate?: number;
  dynamic?: 'auto' | 'force-dynamic' | 'force-static' | 'error';
  dynamicParams?: boolean;
}

export interface LayoutModule {
  default: ComponentType<{ children: ReactNode }>;
  metadata?: HeadMetadata;
  generateMetadata?: (params: Record<string, string>) => Promise<HeadMetadata> | HeadMetadata;
  viewport?: Viewport;
}

export interface TemplateModule {
  default: ComponentType<{ children: ReactNode }>;
}

export interface RouteHandlerModule {
  GET?: (req: Request) => Promise<Response> | Response;
  POST?: (req: Request) => Promise<Response> | Response;
  PUT?: (req: Request) => Promise<Response> | Response;
  DELETE?: (req: Request) => Promise<Response> | Response;
  PATCH?: (req: Request) => Promise<Response> | Response;
  /** Per-route runtime override: 'node' or 'edge' */
  runtime?: 'node' | 'edge';
  /**
   * `false` accepts writes sent by pages of other sites, for this route only
   * (a sign-in provider or a payment page that posts back). The route must
   * then prove who sent the request, e.g. with a signature. `pledge audit`
   * asks for the reason in a `// SAFETY:` comment.
   */
  csrf?: false;
}

export interface MiddlewareModule {
  default: (req: Request) => Promise<import('pledgestack-shared').MiddlewareResult> | import('pledgestack-shared').MiddlewareResult;
  /** Path-based middleware activation via export const matcher = [...] */
  matcher?: Array<string | { regex: string }>;
}

export interface LoadingModule {
  default: ComponentType<Record<string, unknown>>;
}

export interface ErrorModule {
  default: ComponentType<{ error: Error; reset: () => void; children?: ReactNode }>;
}

export interface NotFoundModule {
  default: ComponentType<Record<string, unknown>>;
}

export interface GlobalErrorModule {
  default: ComponentType<{ error: Error; reset: () => void; children?: ReactNode }>;
}

export interface HeadModule {
  default: ComponentType<Record<string, unknown>>;
}

export type HeadMetadata = import('pledgestack-shared').HeadMetadata;
