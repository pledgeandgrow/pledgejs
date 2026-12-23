/**
 * Maintenance mode (ROADMAP-2 goal 190). `pledge maintenance on` writes a
 * small JSON file; every request except the health and readiness probes
 * then gets a 503 page with `Retry-After`, until `pledge maintenance off`
 * removes it. The file is re-checked at most once a second, so an incident
 * responder flips every instance that shares the file (a mounted volume)
 * without a restart. `PLEDGE_MAINTENANCE=1` forces it on from the
 * environment instead.
 *
 * The default path is `<rootDir>/.pledge-maintenance.json`; a read-only
 * container sets `PLEDGE_MAINTENANCE_FILE` to a path on a writable volume.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalPath, escapeHtml } from 'pledgestack-shared';

export interface MaintenanceState {
  /** Shown on the 503 page (plain text, escaped). */
  message?: string;
  /** ISO time maintenance started. */
  since?: string;
  /** `Retry-After` in seconds (default 300). */
  retryAfter?: number;
}

export const MAINTENANCE_FILE_NAME = '.pledge-maintenance.json';

export function maintenanceFilePath(rootDir: string, env: Record<string, string | undefined> = process.env): string {
  return env.PLEDGE_MAINTENANCE_FILE || join(rootDir, MAINTENANCE_FILE_NAME);
}

/** Reads the maintenance file; null when absent. A malformed file still means "on". */
export function readMaintenanceFile(path: string): MaintenanceState | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const state: MaintenanceState = {};
    if (typeof raw.message === 'string') state.message = raw.message.slice(0, 500);
    if (typeof raw.since === 'string') state.since = raw.since;
    if (typeof raw.retryAfter === 'number' && Number.isFinite(raw.retryAfter) && raw.retryAfter > 0) state.retryAfter = Math.floor(raw.retryAfter);
    return state;
  } catch {
    return {};
  }
}

/** A cached check: at most one `stat` per `cacheMs` (default 1000). */
export function createMaintenanceGate(rootDir: string, opts: { env?: Record<string, string | undefined>; cacheMs?: number; now?: () => number } = {}) {
  const env = opts.env ?? process.env;
  const path = maintenanceFilePath(rootDir, env);
  const cacheMs = opts.cacheMs ?? 1000;
  const now = opts.now ?? Date.now;
  let checkedAt = -Infinity;
  let mtime = -1;
  let state: MaintenanceState | null = null;
  return {
    path,
    check(): MaintenanceState | null {
      if (env.PLEDGE_MAINTENANCE === '1') return { message: env.PLEDGE_MAINTENANCE_MESSAGE };
      const t = now();
      if (t - checkedAt < cacheMs) return state;
      checkedAt = t;
      let m: number;
      try {
        m = statSync(path).mtimeMs;
      } catch {
        mtime = -1;
        state = null;
        return null;
      }
      if (m !== mtime || state === null) {
        mtime = m;
        state = readMaintenanceFile(path);
      }
      return state;
    },
  };
}

/** Paths that keep answering during maintenance (probes). */
export function isMaintenanceExempt(pathname: string): boolean {
  const path = canonicalPath(pathname);
  return path === '/health' || path === '/ready';
}

export function maintenanceResponse(state: MaintenanceState): { status: number; headers: Record<string, string>; body: string } {
  const message = state.message || 'We are doing some maintenance and will be back shortly.';
  return {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Retry-After': String(state.retryAfter ?? 300),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
    },
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Maintenance</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1rem;color:#222}</style></head><body><main><h1>Down for maintenance</h1><p>${escapeHtml(message)}</p></main></body></html>`,
  };
}
