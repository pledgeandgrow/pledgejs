/**
 * Field-level read permissions and the cache scope.
 *
 * `f.money().readable('orders.cost')` says who may see a value. A query
 * declared with `output: Order` removes the field for everyone else on the
 * server, so it is never sent, never rendered and never cached in a browser
 * that should not have it. Hiding it in the UI is not the control.
 *
 * `cacheScope(ctx)` names the viewer (user, tenant, roles) as an opaque id.
 * The client cache keeps data for one scope only and empties itself when an
 * answer arrives for another.
 *
 * Server only (uses `node:crypto`).
 */

import { createHash } from 'node:crypto';
import type { Actor, Permissions } from './permissions';
import { ANON_SCOPE } from './query-client';
import type { AnySchema, ColumnDescriptor, FormFieldDescriptor } from './schema';
import type { TenantScope } from './tenancy';

export interface Viewer {
  user?: (Actor & { id?: string }) | null;
  tenant?: TenantScope;
}

/** Names of the schema's `.readable()` fields the viewer may not read. */
export function hiddenFields<P extends string>(schema: AnySchema, viewer: Viewer, permissions?: Permissions<P>): string[] {
  return schema.restrictedFields.filter((name) => {
    const need = schema.fields[name].config.readPermission as P;
    // No permission set or no user: nobody can be shown to hold it.
    return !permissions || !viewer.user || !permissions.can(viewer.user, need);
  });
}

/** Names of the schema's `.writable()` fields the actor may not set. */
export function unwritableFields<P extends string>(schema: AnySchema, viewer: Viewer, permissions?: Permissions<P>): string[] {
  return schema.writeRestrictedFields.filter((name) => {
    const need = schema.fields[name].config.writePermission as P;
    return !permissions || !viewer.user || !permissions.can(viewer.user, need);
  });
}

/** `schema.tableColumns()` without the columns the viewer may not read. */
export function columnsFor<P extends string>(schema: AnySchema, viewer: Viewer, permissions?: Permissions<P>): ColumnDescriptor[] {
  const hidden = new Set(hiddenFields(schema, viewer, permissions));
  return schema.tableColumns().filter((c) => !hidden.has(c.key));
}

/**
 * `schema.formFields()` without the fields the viewer may not set, and
 * without those they may not read (a form would show the current value).
 */
export function formFieldsFor<P extends string>(schema: AnySchema, viewer: Viewer, permissions?: Permissions<P>): FormFieldDescriptor[] {
  const out = new Set([...hiddenFields(schema, viewer, permissions), ...unwritableFields(schema, viewer, permissions)]);
  return schema.formFields().filter((d) => !out.has(d.name));
}

/** A copy of `row` without the fields the viewer may not read. */
export function readableRow<R extends Record<string, unknown>, P extends string>(
  schema: AnySchema,
  row: R,
  viewer: Viewer,
  permissions?: Permissions<P>,
): Partial<R> {
  return omit(row, hiddenFields(schema, viewer, permissions));
}

function omit<R extends Record<string, unknown>>(row: R, hidden: readonly string[]): Partial<R> {
  if (!hidden.length) return row;
  const out: Record<string, unknown> = { ...row };
  for (const k of hidden) delete out[k];
  return out as Partial<R>;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/**
 * Applies `readableRow` to what a query handler returned: one row, an array
 * of rows, or a page (`{ rows: [...] }`, as `repo.list` returns). Anything
 * else is refused, because a restricted field could be hiding in a shape
 * this cannot see into.
 */
export function readableResult<P extends string>(schema: AnySchema, data: unknown, viewer: Viewer, permissions?: Permissions<P>): unknown {
  const hidden = hiddenFields(schema, viewer, permissions);
  if (!hidden.length || data === null || data === undefined) return data;
  const row = (v: unknown): unknown => {
    if (v === null || v === undefined) return v;
    if (!isPlain(v)) throw new Error(`${schema.name}: cannot remove restricted fields from a non-object row`);
    return omit(v, hidden);
  };
  if (Array.isArray(data)) return data.map(row);
  if (isPlain(data) && Array.isArray(data.rows)) return { ...data, rows: data.rows.map(row) };
  return row(data);
}

/**
 * Opaque id of who is looking: user, tenant, roles and direct permissions.
 * Changes on sign-in, sign-out, tenant switch and role change.
 */
export function cacheScope(viewer: Viewer): string {
  const u = viewer.user;
  if (!u) return ANON_SCOPE;
  const roles = [...new Set([...(u.roles ?? []), ...(u.role ? [u.role] : [])])].sort();
  const direct = [...new Set(u.permissions ?? [])].sort();
  const parts = JSON.stringify([u.id ?? null, viewer.tenant?.tenantId ?? null, roles, direct]);
  return createHash('sha256').update(`pledge-cache-scope|${parts}`).digest('base64url').slice(0, 22);
}
