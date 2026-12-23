/**
 * Feature flags per tenant and per role, evaluated on the server
 * (ROADMAP-2 goal 174).
 *
 * - Every flag is off unless something turns it on: a declared default,
 *   a role rule or a tenant rule. Unknown flag names are type errors (and
 *   throw at run time).
 * - Precedence, most specific first: tenant+role rule, tenant rule, role
 *   rule, rule for everyone, declared default. A rule can turn a flag off as well as on, so a
 *   tenant can opt out of a flag its role would otherwise get.
 * - The client never evaluates flags: `clientFlags()` sends the list of
 *   flags that are on for this request, nothing about the rules.
 */

import { HttpError } from './permissions';
import type { TenantScope } from './tenancy';

export interface FlagDefinition {
  description?: string;
  /** Value when no rule matches. Default false (off). */
  default?: boolean;
}

export interface FlagRule {
  flag: string;
  /** Tenant id, or undefined for every tenant. */
  tenant?: string;
  /** Role, or undefined for every role. */
  role?: string;
  enabled: boolean;
}

/** Where rules live. Implement with a table for several instances. */
export interface FlagStore {
  rules(flag: string): Promise<FlagRule[]>;
  set(rule: FlagRule): Promise<void>;
  remove(rule: Omit<FlagRule, 'enabled'>): Promise<void>;
}

export function memoryFlagStore(): FlagStore & { readonly all: FlagRule[] } {
  const all: FlagRule[] = [];
  const same = (a: Omit<FlagRule, 'enabled'>, b: Omit<FlagRule, 'enabled'>) => a.flag === b.flag && a.tenant === b.tenant && a.role === b.role;
  return {
    all,
    async rules(flag) { return all.filter((r) => r.flag === flag).map((r) => ({ ...r })); },
    async set(rule) {
      const i = all.findIndex((r) => same(r, rule));
      if (i >= 0) all[i] = { ...rule };
      else all.push({ ...rule });
    },
    async remove(rule) {
      const i = all.findIndex((r) => same(r, rule));
      if (i >= 0) all.splice(i, 1);
    },
  };
}

/** Who is asking: the tenant (scope or id) and the actor's roles. */
export interface FlagContext {
  tenant?: TenantScope | string | null;
  user?: { role?: string; roles?: readonly string[] } | null;
}

function tenantId(t: FlagContext['tenant']): string | undefined {
  if (!t) return undefined;
  return typeof t === 'string' ? t : t.tenantId;
}

function rolesOf(user: FlagContext['user']): string[] {
  if (!user) return [];
  return [...(user.roles ?? []), ...(user.role ? [user.role] : [])];
}

const FLAG_RE = /^[a-z][a-zA-Z0-9_.-]{0,99}$/;

export interface Flags<N extends string> {
  readonly names: readonly N[];
  isEnabled(flag: N, ctx: FlagContext): Promise<boolean>;
  /** Every flag that is on for this request — the only thing the client gets. */
  clientFlags(ctx: FlagContext): Promise<N[]>;
  /** Turns a flag on or off for a tenant, a role, or a role within a tenant. */
  set(flag: N, scope: { tenant?: string; role?: string }, enabled: boolean): Promise<void>;
  /** Turns a flag on or off where no tenant or role rule says otherwise; null goes back to the declared default. */
  setForEveryone(flag: N, enabled: boolean | null): Promise<void>;
  /** Removes a rule so the next less specific one applies. */
  clear(flag: N, scope: { tenant?: string; role?: string }): Promise<void>;
  /** Throws 404 when the flag is off, so a hidden feature's routes do not exist. */
  assert(flag: N, ctx: FlagContext): Promise<void>;
  /** Wraps a handler that only runs when the flag is on for `ctx`. */
  guard<C extends FlagContext, A extends unknown[], R>(flag: N, handler: (ctx: C, ...args: A) => R | Promise<R>): (ctx: C, ...args: A) => Promise<R>;
}

export function defineFlags<const N extends string>(definitions: Record<N, FlagDefinition>, options: { store?: FlagStore } = {}): Flags<N> {
  const names = Object.keys(definitions) as N[];
  for (const n of names) if (!FLAG_RE.test(n)) throw new Error(`defineFlags: invalid flag name ${JSON.stringify(n)}`);
  const store = options.store ?? memoryFlagStore();
  const known = (flag: string): void => {
    if (!Object.hasOwn(definitions, flag)) throw new Error(`unknown feature flag ${JSON.stringify(flag)}`);
  };
  const checkScope = (scope: { tenant?: string; role?: string }) => {
    for (const v of [scope.tenant, scope.role]) {
      if (v !== undefined && (typeof v !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(v))) throw new Error(`invalid flag scope ${JSON.stringify(v)}`);
    }
  };

  async function isEnabled(flag: N, ctx: FlagContext): Promise<boolean> {
    known(flag);
    const tenant = tenantId(ctx.tenant);
    const roles = rolesOf(ctx.user);
    const rules = await store.rules(flag);
    const pick = (match: (r: FlagRule) => boolean): boolean | undefined => {
      const hits = rules.filter(match);
      if (hits.length === 0) return undefined;
      // Several roles: on if any matching rule turns it on.
      return hits.some((r) => r.enabled);
    };
    const tenantRole = tenant ? pick((r) => r.tenant === tenant && r.role !== undefined && roles.includes(r.role)) : undefined;
    if (tenantRole !== undefined) return tenantRole;
    const tenantOnly = tenant ? pick((r) => r.tenant === tenant && r.role === undefined) : undefined;
    if (tenantOnly !== undefined) return tenantOnly;
    const roleOnly = pick((r) => r.tenant === undefined && r.role !== undefined && roles.includes(r.role));
    if (roleOnly !== undefined) return roleOnly;
    const everyone = pick((r) => r.tenant === undefined && r.role === undefined);
    if (everyone !== undefined) return everyone;
    return definitions[flag].default === true;
  }

  return {
    names,
    isEnabled,
    async clientFlags(ctx) {
      const on: N[] = [];
      for (const n of names) if (await isEnabled(n, ctx)) on.push(n);
      return on;
    },
    async set(flag, scope, enabled) {
      known(flag);
      checkScope(scope);
      if (scope.tenant === undefined && scope.role === undefined) throw new Error('a flag rule needs a tenant, a role or both (setForEveryone changes it for all)');
      await store.set({ flag, tenant: scope.tenant, role: scope.role, enabled: enabled === true });
    },
    async setForEveryone(flag, enabled) {
      known(flag);
      if (enabled === null) await store.remove({ flag });
      else await store.set({ flag, enabled: enabled === true });
    },
    async clear(flag, scope) {
      known(flag);
      checkScope(scope);
      await store.remove({ flag, tenant: scope.tenant, role: scope.role });
    },
    async assert(flag, ctx) {
      if (!(await isEnabled(flag, ctx))) throw new HttpError(404, 'Not Found');
    },
    guard(flag, handler) {
      return async (ctx, ...args) => {
        if (!(await isEnabled(flag, ctx))) throw new HttpError(404, 'Not Found');
        return handler(ctx, ...args);
      };
    },
  };
}
