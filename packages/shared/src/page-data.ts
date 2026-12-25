/**
 * Page data without inline scripts.
 *
 * The server used to hand the browser its route, public env and dehydrated
 * query cache as `<script>window.__PLEDGE_ROUTE__ = {...}</script>`. That is
 * executable code, so under a strict CSP every such tag needed the request's
 * nonce, and a cached page needed its inline scripts hashed instead.
 *
 * Now they are data blocks, `<script type="application/json" id="…">`,
 * which browsers never execute: no nonce, no hash, and the CSP keeps no
 * inline-script allowance at all. The client runtime reads them with
 * `readPageData`; `installPageData` also copies them onto the old
 * `window.__PLEDGE_*__` globals for code that still reads those.
 */

import { escapeJsonForScript } from './render-security';

export const PAGE_DATA = {
  route: { id: '__pledge_route__', global: '__PLEDGE_ROUTE__' },
  env: { id: '__pledge_env__', global: '__PLEDGE_ENV__' },
  dehydrated: { id: '__pledge_dehydrated__', global: '__PLEDGE_DEHYDRATED__' },
} as const;

export type PageDataKind = keyof typeof PAGE_DATA;

/** The data block for one kind of page data. `<` is escaped, so no value can end the block or open a comment. */
export function pageDataScript(kind: PageDataKind, value: unknown): string {
  return `<script type="application/json" id="${PAGE_DATA[kind].id}">${escapeJsonForScript(JSON.stringify(value ?? null))}</script>`;
}

/** Parses one data block's text; null when absent or malformed. */
export function parsePageData(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Reads page data in the browser: the data block, else the legacy global
 * (pages rendered by an older server or a custom renderer). Null on the server.
 */
export function readPageData<T = unknown>(kind: PageDataKind, doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): T | null {
  const fromBlock = doc ? parsePageData(doc.getElementById(PAGE_DATA[kind].id)?.textContent) : null;
  if (fromBlock !== null) return fromBlock as T;
  const g = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>)[PAGE_DATA[kind].global] : undefined;
  return (g ?? null) as T | null;
}

/** Copies every data block onto its legacy `window.__PLEDGE_*__` global (idempotent). */
export function installPageData(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  if (!doc || typeof window === 'undefined') return;
  const w = window as unknown as Record<string, unknown>;
  for (const kind of Object.keys(PAGE_DATA) as PageDataKind[]) {
    const value = parsePageData(doc.getElementById(PAGE_DATA[kind].id)?.textContent);
    if (value !== null) w[PAGE_DATA[kind].global] = value;
  }
}

/** Route data from a fetched HTML document's text (client navigation), either form. */
export function extractRouteData(html: string): unknown {
  const block = new RegExp(`<script type="application/json" id="${PAGE_DATA.route.id}">([^<]*)</script>`).exec(html);
  if (block) return parsePageData(block[1]);
  const legacy = /<script[^>]*>window\.__PLEDGE_ROUTE__\s*=\s*([^<]*?);?<\/script>/.exec(html);
  return legacy ? parsePageData(legacy[1]) : null;
}

/** Values JSON has no form for, so the browser gets what the server rendered with. */
export function encodePageValue(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toJSON() };
  if (typeof value === 'bigint') return { $bigint: String(value) };
  if (Array.isArray(value)) return value.map(encodePageValue);
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodePageValue(v)]));
  return value;
}

function decodeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (typeof value !== 'object' || value === null) return value;
  const { $date, $bigint } = value as { $date?: unknown; $bigint?: unknown };
  const only = Object.keys(value).length === 1;
  if (only && typeof $date === 'string') return new Date($date);
  if (only && typeof $bigint === 'string') return BigInt($bigint);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeValue(v)]));
}

/** The page's props in the browser, from the route data block. */
export function pagePropsFromData(data: { params: Record<string, string>; searchParams: Record<string, string>; input?: unknown }): { params: Record<string, string>; searchParams: Record<string, string> } {
  const input = data.input ? decodeValue(data.input) as { params?: unknown; searchParams?: unknown } : undefined;
  return {
    params: (input?.params ?? data.params) as Record<string, string>,
    searchParams: (input?.searchParams ?? data.searchParams) as Record<string, string>,
  };
}
