/**
 * Checked input for pages (ROADMAP-5 goal 527).
 *
 * A page exports a schema for its route params and its search params, and its
 * component gets the checked values:
 *
 * ```tsx
 * export const input = {
 *   params: defineSchema('order_params', { id: f.string({ max: 64 }) }),
 *   searchParams: defineSearchParams({ page: sp.int({ min: 1 }).default(1) }),
 * };
 *
 * export default function OrderPage({ params, searchParams }: PageInputProps<typeof input>) { … }
 * ```
 *
 * Params the schema refuses name no page: 404. Search params it refuses are
 * a bad request: 400. Neither reaches the page, its layouts or a cache.
 */

import { safeValidate, untrusted, type InputSchema, type SchemaOutput } from './untrusted';
import { pageDataScript } from './page-data';
import type { RouteMatch } from './types';

/** The `input` export of a page. */
export interface PageInputSpec {
  params?: InputSchema<unknown>;
  searchParams?: InputSchema<unknown>;
}

/** The props of a page with an `input` export: `PageInputProps<typeof input>`. */
export interface PageInputProps<I extends PageInputSpec> {
  params: I extends { params: infer S } ? SchemaOutput<S> : Record<string, string>;
  searchParams: I extends { searchParams: infer S } ? SchemaOutput<S> : Record<string, string>;
}

/** The values a page's `input` schemas gave. */
export interface CheckedPageInput {
  params?: unknown;
  searchParams?: unknown;
}

export type PageInputResult =
  | { ok: true; input?: CheckedPageInput }
  | { ok: false; status: 404 | 400; part: 'params' | 'searchParams'; issues?: unknown };

const PARTS = ['params', 'searchParams'] as const;

/** The `input` export of a page module, or undefined. A misspelt part is an error: it would check nothing. */
export function pageInputSpec(mod: unknown, file = 'the page'): PageInputSpec | undefined {
  const spec = (mod as { input?: unknown } | null | undefined)?.input;
  if (spec === undefined) return undefined;
  const fix = "export const input = { params: Schema, searchParams: Schema }";
  if (typeof spec !== 'object' || spec === null) throw new TypeError(`${file}: the \`input\` export holds the page's schemas: ${fix}`);
  for (const key of Object.keys(spec)) {
    if (!(PARTS as readonly string[]).includes(key)) throw new TypeError(`${file}: \`input.${key}\` is not checked. A page has \`params\` and \`searchParams\`: ${fix}`);
  }
  return spec as PageInputSpec;
}

/** Checks a page's params and search params against its `input` export. */
export function checkPageInput(mod: unknown, params: Record<string, string>, searchParams: Record<string, string>, file?: string): PageInputResult {
  const spec = pageInputSpec(mod, file);
  if (!spec) return { ok: true };
  const input: CheckedPageInput = {};
  const values = { params, searchParams };
  for (const part of PARTS) {
    const schema = spec[part];
    if (!schema) continue;
    const r = safeValidate(schema, untrusted(values[part], 'text'));
    if (!r.ok) return { ok: false, status: part === 'params' ? 404 : 400, part, issues: r.error.issues };
    input[part] = r.value;
  }
  return { ok: true, input };
}

/** The `params` and `searchParams` props of a page: the checked values where it has a schema. */
export function pageProps(match: RouteMatch, searchParams: Record<string, string> = {}): { params: Record<string, string>; searchParams: Record<string, string> } {
  return {
    params: (match.input?.params ?? match.params) as Record<string, string>,
    searchParams: (match.input?.searchParams ?? searchParams) as Record<string, string>,
  };
}

/** Values JSON has no form for, so the browser gets what the server rendered with. */
function encodeValue(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toJSON() };
  if (typeof value === 'bigint') return { $bigint: String(value) };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodeValue(v)]));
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

/** The route data block of a rendered page: what the browser hydrates it with. */
export function routeDataScript(match: RouteMatch, searchParams: Record<string, string> = {}): string {
  return pageDataScript('route', routeData(match, searchParams));
}

export function routeData(match: RouteMatch, searchParams: Record<string, string> = {}): { params: Record<string, string>; searchParams: Record<string, string>; pattern: string; input?: unknown } {
  return {
    params: match.params,
    searchParams,
    pattern: match.route.pattern,
    ...(match.input ? { input: encodeValue(match.input) } : {}),
  };
}

/** The page's props in the browser, from the route data block. */
export function pagePropsFromData(data: { params: Record<string, string>; searchParams: Record<string, string>; input?: unknown }): { params: Record<string, string>; searchParams: Record<string, string> } {
  const input = data.input ? decodeValue(data.input) as CheckedPageInput : undefined;
  return {
    params: (input?.params ?? data.params) as Record<string, string>,
    searchParams: (input?.searchParams ?? data.searchParams) as Record<string, string>,
  };
}
