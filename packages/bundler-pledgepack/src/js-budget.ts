/**
 * Per-page measured JS budget report (ROADMAP goal 79).
 *
 * Dashboards stay fast by shipping server-rendered pages with small
 * interactive islands (`Island` / `SelectiveHydration` in
 * pledgestack-client). This report makes the cost visible per route: the
 * JS PledgePack actually emitted (`js_bytes` in the v2 route manifest)
 * against the budget from `jsBudgets` (default DEFAULT_JS_BUDGET), the
 * same numbers pledgepack enforces as PP-BUD-001.
 */

import { existsSync, readFileSync } from 'node:fs';
import type { ManifestRouteV2, ManifestRouteV3 } from './manifest';
import { DEFAULT_JS_BUDGET, DEFAULT_JS_BUDGET_BROTLI } from './policy';
import { toPledgepackPath } from './entries';

export interface JsBudgetConfig {
  default?: number;
  /** Exact route paths, or prefixes ending in `/*`. */
  routes?: Record<string, number>;
}

export interface RouteJsBudget {
  path: string;
  jsBytes: number;
  budget: number;
  /** jsBytes / budget. */
  ratio: number;
  status: 'ok' | 'warn' | 'over';
  /** Number of client JS chunks (islands + runtime) shipped for the route. */
  jsAssets: number;
  /** What `jsBytes` counts: raw bytes (manifest v2) or brotli transfer (manifest v3, ROADMAP-2 goal 105). */
  measure: 'raw' | 'brotli';
  /** Manifest v3 transfer sizes of every file the route loads. */
  transfer?: { raw: number; gzip: number; brotli: number };
}

export interface JsBudgetReport {
  routes: RouteJsBudget[];
  over: string[];
  totalJsBytes: number;
}

/** Budget for `path`: exact match, then the longest `/*` prefix, then the default. */
export function budgetFor(path: string, budgets: JsBudgetConfig = {}, fallback = DEFAULT_JS_BUDGET): number {
  const routes = budgets.routes ?? {};
  if (Object.hasOwn(routes, path)) return routes[path];
  let best: { len: number; value: number } | null = null;
  for (const [pattern, value] of Object.entries(routes)) {
    if (!pattern.endsWith('/*')) continue;
    const prefix = pattern.slice(0, -2);
    if ((path === prefix || path.startsWith(`${prefix}/`)) && (!best || prefix.length > best.len)) best = { len: prefix.length, value };
  }
  return best?.value ?? budgets.default ?? fallback;
}

export function jsBudgetReport(
  routes: readonly (Pick<ManifestRouteV2, 'path' | 'js_bytes' | 'client_assets'> & { file?: string; js_transfer?: ManifestRouteV3['js_transfer'] })[],
  budgets: JsBudgetConfig = {},
  opts: { warnAt?: number } = {},
): JsBudgetReport {
  const warnAt = opts.warnAt ?? 0.8;
  const out: RouteJsBudget[] = routes
    // API route handlers (app/**/route.ts) render no page and ship no JS of
    // their own; the shared client entry pledgepack attributes to them is
    // not theirs to budget.
    .filter((r) => !(r.file && /(^|[\\/])route\.[cm]?[jt]sx?$/.test(r.file)))
    .map((r) => {
      // Manifest v3: budgets count brotli bytes of every file the route
      // loads (pledgepack's js_transfer), as PP-BUD-001 does with a v2 policy.
      const v3 = r.js_transfer !== undefined;
      const bytes = v3 ? r.js_transfer!.brotli : r.js_bytes;
      const budget = v3 ? budgetFor(r.path, v3Budgets(budgets), DEFAULT_JS_BUDGET_BROTLI) : budgetFor(r.path, budgets);
      const ratio = budget > 0 ? bytes / budget : bytes > 0 ? Infinity : 0;
      return {
        path: r.path,
        jsBytes: bytes,
        measure: v3 ? 'brotli' : 'raw',
        ...(v3 ? { transfer: { ...r.js_transfer! } } : {}),
        budget,
        ratio,
        status: ratio > 1 ? 'over' : ratio >= warnAt ? 'warn' : 'ok',
        jsAssets: (r.client_assets ?? []).filter((a) => a.kind === 'js' || a.file.endsWith('.js')).length,
      } satisfies RouteJsBudget;
    })
    .sort((a, b) => b.ratio - a.ratio || a.path.localeCompare(b.path));
  return {
    routes: out,
    over: out.filter((r) => r.status === 'over').map((r) => r.path),
    totalJsBytes: out.reduce((n, r) => n + r.jsBytes, 0),
  };
}

/** Config budgets keyed by pledgestack patterns, re-keyed to pledgepack paths (`[id]` → `:id`). */
function v3Budgets(b: JsBudgetConfig): JsBudgetConfig {
  const routes: Record<string, number> = {};
  for (const [k, v] of Object.entries(b.routes ?? {})) routes[k.endsWith('/*') ? `${toPledgepackPath(k.slice(0, -2))}/*` : toPledgepackPath(k)] = v;
  return { ...b, routes };
}

function kb(n: number): string {
  return `${(n / 1000).toFixed(1)} kB`;
}

/** Human-readable table, largest budget share first. */
export function formatJsBudgetReport(report: JsBudgetReport, opts: { strict?: boolean } = {}): string {
  // Over budget is an error only under `security: 'strict'` (CONTRACT §4,
  // PP-BUD-001); otherwise it is a warning and must not read as a failure.
  const mark = { ok: '✓', warn: '⚠', over: opts.strict ? '✗' : '▲' } as const;
  const width = Math.max(5, ...report.routes.map((r) => r.path.length));
  const lines = report.routes.map(
    (r) =>
      `  ${mark[r.status]} ${r.path.padEnd(width)}  ${kb(r.jsBytes).padStart(9)} / ${kb(r.budget).padStart(9)}  ${String(Math.round(r.ratio * 100)).padStart(3)}%  ${r.jsAssets} chunk${r.jsAssets === 1 ? '' : 's'}` +
      (r.transfer ? `  (brotli; raw ${kb(r.transfer.raw)}, gzip ${kb(r.transfer.gzip)})` : ''),
  );
  const summary = report.over.length
    ? `  ${report.over.length} route(s) over budget (PP-BUD-001): split into islands or lazy-load heavy widgets`
    : '  all routes within their JS budget';
  return ['  Client JS per route:', ...lines, summary].join('\n');
}

/** Reads `__pledge_ps_manifest.json` and builds the report; `null` when absent or not v2. */
export function jsBudgetReportFromManifest(manifestPath: string, budgets?: JsBudgetConfig): JsBudgetReport | null {
  if (!existsSync(manifestPath)) return null;
  try {
    const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as { schema_version?: number; routes?: unknown };
    if ((m.schema_version !== 2 && m.schema_version !== 3) || !Array.isArray(m.routes)) return null;
    const routes = m.routes.filter(
      (r): r is ManifestRouteV2 => typeof r === 'object' && r !== null && typeof (r as ManifestRouteV2).path === 'string' && Number.isInteger((r as ManifestRouteV2).js_bytes),
    );
    return jsBudgetReport(routes, budgets);
  } catch {
    return null;
  }
}
