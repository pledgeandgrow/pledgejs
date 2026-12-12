/**
 * Multi-tenancy (ROADMAP goal 76) and the schema-driven repository.
 *
 * A tenant-scoped schema (`defineSchema(name, fields, { tenantColumn })`)
 * can only be queried through a repository whose every method takes a
 * `TenantScope` first. The scope is added to every WHERE clause and forced
 * onto every INSERT, so a row of tenant A is invisible to a query carrying
 * tenant B's scope — there is no code path that forgets the filter.
 * Global tables take the explicit `GLOBAL_SCOPE` instead, so "unscoped" is
 * always a visible decision in the code.
 */

import { randomUUID } from 'node:crypto';
import { fromPlaceholders, type Database, type SqlQuery } from './db';
import { quoteIdent, type AnySchema, type InferInput, type InferRow } from './schema';
import { decryptField, encryptField, type FieldKeyring } from './field-encryption';

const TENANT_BRAND: unique symbol = Symbol('pledge.tenantScope');
const GLOBAL_BRAND: unique symbol = Symbol('pledge.globalScope');

export interface TenantScope {
  readonly tenantId: string;
  readonly [TENANT_BRAND]: true;
}
export interface GlobalScope {
  readonly [GLOBAL_BRAND]: true;
}

export class TenantScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantScopeError';
  }
}

const TENANT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Creates a scope for `tenantId` — derive it from the authenticated session, never from input. */
export function tenantScope(tenantId: string): TenantScope {
  if (typeof tenantId !== 'string' || !TENANT_ID_RE.test(tenantId)) {
    throw new TenantScopeError(`invalid tenant id: ${JSON.stringify(tenantId)}`);
  }
  return Object.freeze({ tenantId, [TENANT_BRAND]: true as const });
}

/** Explicit marker for tables that are not tenant-scoped. */
export const GLOBAL_SCOPE: GlobalScope = Object.freeze({ [GLOBAL_BRAND]: true as const });

export function isTenantScope(v: unknown): v is TenantScope {
  return typeof v === 'object' && v !== null && (v as TenantScope)[TENANT_BRAND] === true;
}

export type Scope = TenantScope | GlobalScope;

export interface ListOptions {
  page?: number;
  pageSize?: number;
  sort?: string;
  dir?: 'asc' | 'desc';
  /** Exact-match filters on schema fields. */
  filters?: Record<string, unknown>;
  /** Case-insensitive substring search over `searchFields`. */
  q?: string;
  searchFields?: string[];
}

export interface Repository<S extends AnySchema> {
  readonly schema: S;
  list(scope: Scope, opts?: ListOptions): Promise<{ rows: InferRow<S>[]; total: number; page: number; pageSize: number }>;
  get(scope: Scope, id: string): Promise<InferRow<S> | null>;
  create(scope: Scope, input: InferInput<S>): Promise<InferRow<S>>;
  update(scope: Scope, id: string, patch: Partial<InferInput<S>>): Promise<InferRow<S> | null>;
  remove(scope: Scope, id: string): Promise<boolean>;
}

export const MAX_PAGE_SIZE = 200;

/** Query builder state: placeholders are numbered as values are added. */
class Builder {
  readonly values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
  q(text: string): SqlQuery {
    return fromPlaceholders(text, this.values);
  }
}

export interface RepositoryOptions {
  /** Keys for `.encrypted()` fields (goal 150). Required when the schema has any. */
  keyring?: FieldKeyring;
}

export function createRepository<S extends AnySchema>(db: Database, schema: S, options: RepositoryOptions = {}): Repository<S> {
  const encrypted = new Set<string>(schema.encryptedFields);
  if (encrypted.size && !options.keyring) {
    throw new Error(`${schema.name} has encrypted fields (${[...encrypted].join(', ')}): pass createRepository(db, schema, { keyring })`);
  }
  const encryptRow = async (row: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (!encrypted.size) return row;
    const out = { ...row };
    for (const k of encrypted) {
      if (typeof out[k] === 'string') out[k] = await encryptField(options.keyring!, schema.name, k, out[k] as string);
    }
    return out;
  };
  const decryptRow = async (row: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (!encrypted.size) return row;
    const out = { ...row };
    for (const k of encrypted) {
      if (typeof out[k] === 'string') out[k] = await decryptField(options.keyring!, schema.name, k, out[k] as string);
    }
    return out;
  };
  const refuseEncrypted = (what: string, keys: Iterable<string>) => {
    for (const k of keys) if (encrypted.has(k)) throw new Error(`${schema.name}.${k} is encrypted: it cannot be used to ${what}`);
  };
  const table = quoteIdent(schema.name);
  const tenantCol = schema.options.tenantColumn ? quoteIdent(schema.options.tenantColumn) : null;
  const pk = schema.primaryKey;
  const fields = new Set<string>(schema.fieldNames);

  const scopeClause = (scope: Scope, b: Builder): string[] => {
    if (tenantCol) {
      if (!isTenantScope(scope)) {
        throw new TenantScopeError(`${schema.name} is tenant-scoped: every query must carry a TenantScope`);
      }
      return [`${tenantCol} = ${b.add(scope.tenantId)}`];
    }
    if (scope !== GLOBAL_SCOPE) {
      throw new TenantScopeError(`${schema.name} is not tenant-scoped: pass GLOBAL_SCOPE explicitly`);
    }
    return [];
  };
  const requirePk = (): string => {
    if (!pk) throw new Error(`${schema.name} has no f.id() primary key`);
    return pk;
  };
  const where = (clauses: string[]) => (clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '');
  const fromDb = async (row: Record<string, unknown>) => schema.fromRow(await decryptRow(row)) as InferRow<S>;
  const columnList = [...fields].map(quoteIdent).join(', ');

  const repo: Repository<S> = {
    schema,
    async list(scope, opts = {}) {
      const b = new Builder();
      const clauses = scopeClause(scope, b);
      refuseEncrypted('filter', Object.keys(opts.filters ?? {}));
      if (opts.q) refuseEncrypted('search', opts.searchFields ?? []);
      if (opts.sort) refuseEncrypted('sort', [opts.sort]);
      const dbFilters = schema.toRow(opts.filters ?? {}, db.dialect);
      for (const [k, v] of Object.entries(dbFilters)) {
        if (!fields.has(k) || v === undefined) continue;
        clauses.push(v === null ? `${quoteIdent(k)} IS NULL` : `${quoteIdent(k)} = ${b.add(v)}`);
      }
      if (opts.q && opts.searchFields?.length) {
        const needle = `%${opts.q.slice(0, 200).toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        const ors = opts.searchFields
          .filter((k) => fields.has(k))
          .map((k) => `LOWER(${quoteIdent(k)}) LIKE ${b.add(needle)} ESCAPE '\\'`);
        if (ors.length) clauses.push(`(${ors.join(' OR ')})`);
      }
      const page = Math.max(1, Math.floor(opts.page ?? 1));
      const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(opts.pageSize ?? 20)));
      // Sort column must be a schema field: identifiers can't be parameters,
      // so an allowlist is the only safe option.
      const sortCol = opts.sort && fields.has(opts.sort) ? opts.sort : pk;
      const order = sortCol ? ` ORDER BY ${quoteIdent(sortCol)} ${opts.dir === 'desc' ? 'DESC' : 'ASC'}` : '';
      const countB = new Builder();
      countB.values.push(...b.values);
      const [{ n }] = await db.query<{ n: number | string | bigint }>(countB.q(`SELECT COUNT(*) AS n FROM ${table}${where(clauses)}`));
      const limit = b.add(pageSize);
      const offset = b.add((page - 1) * pageSize);
      const rows = await db.query<Record<string, unknown>>(b.q(`SELECT ${columnList} FROM ${table}${where(clauses)}${order} LIMIT ${limit} OFFSET ${offset}`));
      return { rows: await Promise.all(rows.map(fromDb)), total: Number(n), page, pageSize };
    },
    async get(scope, id) {
      const b = new Builder();
      const clauses = scopeClause(scope, b);
      clauses.push(`${quoteIdent(requirePk())} = ${b.add(id)}`);
      const rows = await db.query<Record<string, unknown>>(b.q(`SELECT ${columnList} FROM ${table}${where(clauses)}`));
      return rows[0] ? await fromDb(rows[0]) : null;
    },
    async create(scope, input) {
      const parsed = schema.parse(input);
      if (!parsed.ok) throw new Error(`invalid ${schema.name}: ${JSON.stringify(parsed.errors)}`);
      const value: Record<string, unknown> = { ...(parsed.value as Record<string, unknown>) };
      if (pk) value[pk] = randomUUID();
      const plainRow = schema.toRow(value, db.dialect);
      const row = await encryptRow(plainRow);
      const b = new Builder();
      const cols: string[] = [];
      const phs: string[] = [];
      if (tenantCol) {
        if (!isTenantScope(scope)) throw new TenantScopeError(`${schema.name} is tenant-scoped: every query must carry a TenantScope`);
        cols.push(tenantCol);
        phs.push(b.add(scope.tenantId));
      } else scopeClause(scope, new Builder());
      for (const [k, v] of Object.entries(row)) {
        cols.push(quoteIdent(k));
        phs.push(b.add(v));
      }
      await db.execute(b.q(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${phs.join(', ')})`));
      return schema.fromRow(plainRow) as InferRow<S>;
    },
    async update(scope, id, patch) {
      const parsed = schema.parse(patch, { partial: true });
      if (!parsed.ok) throw new Error(`invalid ${schema.name}: ${JSON.stringify(parsed.errors)}`);
      const row = await encryptRow(schema.toRow(parsed.value as Record<string, unknown>, db.dialect));
      const b = new Builder();
      const sets = Object.entries(row).filter(([k]) => k !== pk).map(([k, v]) => `${quoteIdent(k)} = ${b.add(v)}`);
      const clauses = scopeClause(scope, b);
      clauses.push(`${quoteIdent(requirePk())} = ${b.add(id)}`);
      if (sets.length) {
        const { rowsAffected } = await db.execute(b.q(`UPDATE ${table} SET ${sets.join(', ')}${where(clauses)}`));
        if (rowsAffected === 0) return null;
      }
      return repo.get(scope, id);
    },
    async remove(scope, id) {
      const b = new Builder();
      const clauses = scopeClause(scope, b);
      clauses.push(`${quoteIdent(requirePk())} = ${b.add(id)}`);
      const { rowsAffected } = await db.execute(b.q(`DELETE FROM ${table}${where(clauses)}`));
      return rowsAffected > 0;
    },
  };
  return repo;
}
