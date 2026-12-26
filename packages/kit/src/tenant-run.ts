/**
 * Work that belongs to a tenant but runs outside its request: jobs, scripts,
 * webhooks (ROADMAP-5 goals 529 and 530). Inside `runAsTenant()` caches,
 * `job.enqueue()` and the jobs dashboard act as in a request of that tenant.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { installTenantRun } from 'pledgestack-shared/tenant';
import type { TenantScope } from './tenancy';

// One store per process: the server and the app's bundle each load this module.
const KEY = Symbol.for('pledgestack.tenantRunStorage');
const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<Set<string>> | undefined>;
const storage = (g[KEY] ??= new AsyncLocalStorage<Set<string>>());
installTenantRun(() => storage.getStore());

/** Runs `fn` for `tenant` and for nobody else, whatever request it was called in. */
export function runAsTenant<T>(tenant: TenantScope | null, fn: () => T): T {
  return storage.run(new Set(tenant ? [tenant.tenantId] : []), fn);
}

/** @internal The same by id, without making a scope: the caller's own request must not count as working for it. */
export function runForTenantId<T>(tenantId: string | undefined, fn: () => T): T {
  return storage.run(new Set(tenantId === undefined ? [] : [tenantId]), fn);
}
