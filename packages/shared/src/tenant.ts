/**
 * What the framework knows about tenants while it runs (ROADMAP-5 goals 528
 * and 529). Safe to load in a browser: schemas are shared with client code.
 *
 * - The tables that hold rows of tenants, listed by `defineSchema`; the guard
 *   in ./tenant-guard.ts reads them before a hand-written query runs.
 * - The tenants the current request (or job) works for, noted by
 *   `tenantScope()`. Caches make them part of their key.
 */

import { requestScoped } from './request-scope';

interface Registry {
  tables: Map<string, string>;
  /** What the guard found for a query text, until another table is listed. */
  verdicts: Map<string, string | null>;
  /** Tables whose rows Postgres keeps apart as well (ROADMAP-4 goal 339). */
  secured: Set<string>;
}

// One list per process: the server and the app's bundle each load this module.
const REGISTRY = Symbol.for('pledgestack.tenantTables');
const RUN = Symbol.for('pledgestack.tenantRun');
const SLOT = 'pledgestack.tenants';
const g = globalThis as unknown as Record<symbol, unknown>;

/** @internal */
export const tenantRegistry: Registry = (g[REGISTRY] ??= { tables: new Map(), verdicts: new Map(), secured: new Set() }) as Registry;

/** @internal Called by `defineSchema`: rows of `table` belong to the tenant in `column`. */
export function registerTenantTable(table: string, column: string): void {
  if (tenantRegistry.tables.get(table) === column) return;
  tenantRegistry.tables.set(table, column);
  tenantRegistry.verdicts.clear();
}

/** The column that holds the tenant, for each table that has one. */
export function tenantTables(): ReadonlyMap<string, string> {
  return tenantRegistry.tables;
}

/** @internal Called by `defineSchema` for tables with `rowSecurity`. */
export function registerRowSecurity(table: string): void {
  tenantRegistry.secured.add(table);
}

/** The tables with row-level security in Postgres. */
export function rowSecurityTables(): ReadonlySet<string> {
  return tenantRegistry.secured;
}

/** @internal Server only: how to find the tenants of a job, which runs outside every request. */
export function installTenantRun(current: () => Set<string> | undefined): void {
  g[RUN] = current;
}

function slot(): Set<string> | null {
  const run = (g[RUN] as (() => Set<string> | undefined) | undefined)?.();
  return run ?? requestScoped(SLOT, () => new Set<string>());
}

/** @internal Called by `tenantScope()`: the current request or job works for this tenant. */
export function noteTenant(tenantId: string): void {
  slot()?.add(tenantId);
}

/** The tenants the current request or job has made a scope for, sorted; empty outside of both. */
export function currentTenants(): string[] {
  return [...(slot() ?? [])].sort();
}

/**
 * @internal The part of a cache key that keeps tenants apart, empty without a
 * tenant. A request that works for several tenants has a key of its own.
 */
export function tenantCacheKey(): string {
  const ids = currentTenants();
  // Tenant ids hold neither `,` nor `#` (see `tenantScope()`).
  return ids.length ? `#tenant=${ids.join(',')}` : '';
}
