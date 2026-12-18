/**
 * The build report: client JS per route, what each route loads, and how
 * the sizes moved across builds.
 *
 *   pledge build           appends the size profile to the build history
 *                          (`.pledge-cache/build-history.json`) when it
 *                          changed since the last entry
 *   pledge report build    writes `.pledge/report/build.{json,html}`
 *
 * The history lives outside `.pledge/`: `pledge verify` compares that tree
 * byte for byte, and a rebuild with identical sizes adds no entry. Cache
 * `.pledge-cache/` in CI (or copy the file somewhere kept) to see the trend
 * across machines.
 *
 * The HTML is one static page: inline SVG and CSS, no script, so it opens
 * under the strict CSP and from a file:// URL alike.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsBudgetConfig, JsBudgetReport } from 'pledgestack-bundler-pledgepack';

export const BUILD_HISTORY_FILE = join('.pledge-cache', 'build-history.json');
/** Entries kept in the history (oldest dropped first). */
export const BUILD_HISTORY_MAX = 100;

export interface RouteAsset {
  file: string;
  kind: string;
  bytes: number;
}

export interface BuildReportRoute {
  path: string;
  jsBytes: number;
  budget: number;
  ratio: number;
  status: 'ok' | 'warn' | 'over';
  measure: 'raw' | 'brotli';
  assets: RouteAsset[];
}

export interface BuildReport {
  schema: 'pledge-build-report/v1';
  routes: BuildReportRoute[];
  totalJsBytes: number;
  over: string[];
}

export interface BuildHistoryEntry {
  /** ISO time of the build. */
  at: string;
  /** Git commit, when the app is in a checkout. */
  commit?: string;
  totalJsBytes: number;
  routes: Record<string, number>;
}

interface ManifestRoute {
  path?: unknown;
  client_assets?: unknown;
}

/** Joins the budget report with the per-route asset lists of the manifest. */
export function buildReport(budget: JsBudgetReport, manifestRoutes: readonly ManifestRoute[]): BuildReport {
  const assetsOf = new Map<string, RouteAsset[]>();
  for (const r of manifestRoutes) {
    if (typeof r.path !== 'string' || !Array.isArray(r.client_assets)) continue;
    assetsOf.set(
      r.path,
      r.client_assets
        .filter((a): a is RouteAsset => typeof a === 'object' && a !== null && typeof (a as RouteAsset).file === 'string')
        .map((a) => ({ file: a.file, kind: String(a.kind ?? ''), bytes: Number.isInteger(a.bytes) ? a.bytes : 0 }))
        .sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file)),
    );
  }
  return {
    schema: 'pledge-build-report/v1',
    routes: budget.routes.map((r) => ({
      path: r.path,
      jsBytes: r.jsBytes,
      budget: r.budget,
      ratio: r.ratio,
      status: r.status,
      measure: r.measure,
      assets: assetsOf.get(r.path) ?? [],
    })),
    totalJsBytes: budget.totalJsBytes,
    over: budget.over,
  };
}

/** Reads the manifest and builds the report; `null` without a v2/v3 manifest. */
export async function buildReportFromManifest(manifestPath: string, budgets?: JsBudgetConfig): Promise<BuildReport | null> {
  const { jsBudgetReportFromManifest } = await import('pledgestack-bundler-pledgepack');
  const budget = jsBudgetReportFromManifest(manifestPath, budgets);
  if (!budget) return null;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { routes: ManifestRoute[] };
  return buildReport(budget, manifest.routes);
}

export function readBuildHistory(path: string): BuildHistoryEntry[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { entries?: unknown };
    return Array.isArray(parsed.entries)
      ? parsed.entries.filter(
          (e): e is BuildHistoryEntry =>
            typeof e === 'object' && e !== null && typeof (e as BuildHistoryEntry).at === 'string' && Number.isFinite((e as BuildHistoryEntry).totalJsBytes),
        )
      : [];
  } catch {
    // A corrupt history is not worth failing a build over: start again.
    return [];
  }
}

function sameSizes(a: BuildHistoryEntry, b: BuildHistoryEntry): boolean {
  const ka = Object.keys(a.routes);
  return a.totalJsBytes === b.totalJsBytes && ka.length === Object.keys(b.routes).length && ka.every((k) => a.routes[k] === b.routes[k]);
}

/**
 * Appends this build to the history unless its sizes equal the last
 * entry's. Returns whether an entry was added.
 */
export function recordBuildHistory(path: string, report: BuildReport, meta: { at?: Date; commit?: string } = {}): boolean {
  const entry: BuildHistoryEntry = {
    at: (meta.at ?? new Date()).toISOString(),
    ...(meta.commit ? { commit: meta.commit } : {}),
    totalJsBytes: report.totalJsBytes,
    routes: Object.fromEntries(report.routes.map((r) => [r.path, r.jsBytes])),
  };
  const entries = readBuildHistory(path);
  const last = entries[entries.length - 1];
  if (last && sameSizes(last, entry)) return false;
  entries.push(entry);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ schema: 'pledge-build-history/v1', entries: entries.slice(-BUILD_HISTORY_MAX) }, null, 2)}\n`);
  return true;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function kb(n: number): string {
  return `${(n / 1000).toFixed(1)} kB`;
}

/** Polyline points for `values`, scaled into a `w`×`h` box. */
function sparkPoints(values: number[], w: number, h: number): string {
  if (values.length === 0) return '';
  const max = Math.max(...values, 1);
  const step = values.length > 1 ? w / (values.length - 1) : 0;
  return values.map((v, i) => `${(i * step).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`).join(' ');
}

function delta(now: number, before: number | undefined): string {
  if (before === undefined) return '<span class="new">new</span>';
  const d = now - before;
  if (d === 0) return '<span class="same">±0</span>';
  return `<span class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${kb(Math.abs(d))}</span>`;
}

/** The report as one static HTML page. */
export function renderBuildReportHtml(report: BuildReport, history: BuildHistoryEntry[]): string {
  const prev = history.length >= 2 ? history[history.length - 2] : undefined;
  const totals = history.map((e) => e.totalJsBytes);
  const measure = report.routes[0]?.measure === 'brotli' ? 'brotli transfer size' : 'raw size';
  const rows = report.routes
    .map((r) => {
      const pct = Math.min(100, Math.round(r.ratio * 100));
      const series = history.map((e) => e.routes[r.path]).filter((v): v is number => v !== undefined);
      const assets = r.assets.length
        ? `<details><summary>${r.assets.length} file${r.assets.length === 1 ? '' : 's'}</summary><ul>${r.assets
            .map((a) => `<li><code>${esc(a.file)}</code> <span class="kind">${esc(a.kind)}</span> ${kb(a.bytes)}</li>`)
            .join('')}</ul></details>`
        : '<span class="muted">no client JS</span>';
      return `<tr class="${r.status}">
<td><code>${esc(r.path)}</code></td>
<td class="num">${kb(r.jsBytes)}</td>
<td class="num">${kb(r.budget)}</td>
<td><div class="bar"><div style="width:${pct}%"></div></div> ${Math.round(r.ratio * 100)}%</td>
<td class="num">${delta(r.jsBytes, prev?.routes[r.path])}</td>
<td>${series.length > 1 ? `<svg width="80" height="20" aria-label="history"><polyline points="${sparkPoints(series, 80, 20)}"/></svg>` : ''}</td>
<td>${assets}</td>
</tr>`;
    })
    .join('\n');
  const trend =
    totals.length > 1
      ? `<svg class="trend" width="600" height="80" role="img" aria-label="Total client JS over ${totals.length} builds"><polyline points="${sparkPoints(totals, 600, 80)}"/></svg>
<p class="muted">${totals.length} builds, from ${esc(history[0].at)} to ${esc(history[history.length - 1].at)}: latest ${kb(totals[totals.length - 1])}, lowest ${kb(Math.min(...totals))}, peak ${kb(Math.max(...totals))}</p>`
      : '<p class="muted">The trend appears after the next build whose sizes differ.</p>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Build report</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:2rem;color:#111;background:#fff}
h1{font-size:1.4rem}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.4rem .6rem;border-bottom:1px solid #ddd;vertical-align:top}
.num{text-align:right;white-space:nowrap}.bar{display:inline-block;width:120px;height:8px;background:#eee;vertical-align:middle}.bar div{height:100%;background:#2a7}
tr.warn .bar div{background:#d90}tr.over .bar div{background:#c22}tr.over td:first-child{font-weight:600}
.up{color:#c22}.down{color:#2a7}.same,.muted{color:#777}.new{color:#06c}.kind{color:#777;font-size:.85em}
polyline{fill:none;stroke:#2a7;stroke-width:2}ul{margin:.3rem 0;padding-left:1.2rem}code{font-size:.9em}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}th,td{border-color:#333}.bar{background:#333}}
</style>
</head>
<body>
<h1>Build report</h1>
<p>Client JS per route (${measure}): ${report.routes.length} route${report.routes.length === 1 ? '' : 's'}, ${kb(report.totalJsBytes)} in total${
    report.over.length ? `, <strong>${report.over.length} over budget</strong>` : ', all within budget'
  }.</p>
<h2>Total over time</h2>
${trend}
<h2>Routes</h2>
<table>
<thead><tr><th>Route</th><th class="num">JS</th><th class="num">Budget</th><th>Share</th><th class="num">Since last</th><th>History</th><th>Loads</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</body>
</html>
`;
}
