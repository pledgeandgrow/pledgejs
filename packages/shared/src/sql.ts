/**
 * `sql` tagged template (ROADMAP goal 36, VISION "typed strings").
 *
 * Database adapters accept only `SqlQuery` values. A `SqlQuery` keeps the
 * static SQL text and the interpolated values apart: every `${value}` becomes
 * a bind parameter (`$1..$n` for Postgres, `?` for SQLite/MySQL), so string
 * concatenation of user input into SQL is not expressible — passing a
 * `string` to an adapter's `query()` is a compile-time error.
 *
 * @example
 * const q = sql`select * from orders where id = ${id} and ${sql.identifier(col)} > ${min}`;
 * q.text;      // 'select * from orders where id = $1 and "total" > $2'
 * q.values;    // [id, min]
 * q.toSqlite() // { text: 'select ... id = ? and "total" > ?', values: [id, min] }
 */

const SQL_QUERY: unique symbol = Symbol.for('pledgestack.SqlQuery');
const ACROSS_TENANTS: unique symbol = Symbol.for('pledgestack.SqlQuery.acrossTenants');

export type SqlDialect = 'postgres' | 'sqlite' | 'mysql';

/** A compiled query for one dialect. */
export interface CompiledSql {
  text: string;
  values: unknown[];
}

export type SqlPart =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'ident'; readonly parts: readonly string[] };

/** A parameterized SQL query or fragment built with `sql\`\``. */
export interface SqlQuery {
  readonly [SQL_QUERY]: true;
  /** @internal Set by `acrossTenants()`: why the query may see every tenant. */
  readonly [ACROSS_TENANTS]?: string;
  /** @internal Flattened parts. */
  readonly parts: readonly SqlPart[];
  /** Postgres text with `$1..$n` placeholders. */
  readonly text: string;
  /** Bind values, in placeholder order. */
  readonly values: unknown[];
  /** Compile for a dialect. */
  compile(dialect: SqlDialect): CompiledSql;
  /** `?` placeholders (SQLite). */
  toSqlite(): CompiledSql;
  /** `?` placeholders and backtick identifiers (MySQL). */
  toMysql(): CompiledSql;
  /** `$n` placeholders (Postgres) — same as `{ text, values }`. */
  toPostgres(): CompiledSql;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function compileParts(parts: readonly SqlPart[], dialect: SqlDialect): CompiledSql {
  let text = '';
  const values: unknown[] = [];
  for (const part of parts) {
    if (part.kind === 'text') text += part.text;
    else if (part.kind === 'value') {
      values.push(part.value);
      text += dialect === 'postgres' ? `$${values.length}` : '?';
    } else {
      const q = dialect === 'mysql' ? '`' : '"';
      text += part.parts.map((p) => q + p + q).join('.');
    }
  }
  return { text, values };
}

function mint(parts: readonly SqlPart[], across?: string): SqlQuery {
  const frozen = Object.freeze(parts.slice());
  return Object.freeze({
    [SQL_QUERY]: true as const,
    ...(across === undefined ? {} : { [ACROSS_TENANTS]: across }),
    parts: frozen,
    get text() {
      return compileParts(frozen, 'postgres').text;
    },
    get values() {
      return compileParts(frozen, 'postgres').values;
    },
    compile: (dialect: SqlDialect) => compileParts(frozen, dialect),
    toSqlite: () => compileParts(frozen, 'sqlite'),
    toMysql: () => compileParts(frozen, 'mysql'),
    toPostgres: () => compileParts(frozen, 'postgres'),
  });
}

/** True when `value` was built by `sql\`\``, `sql.identifier`, `sql.join` or `unsafeSql`. */
export function isSqlQuery(value: unknown): value is SqlQuery {
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[SQL_QUERY] === true;
}

/**
 * Runtime guard for database sinks: throws `TypeError` for anything that is
 * not a `SqlQuery` (a raw string from a JavaScript caller).
 */
export function assertSqlQuery(value: unknown, sink = 'database adapter'): SqlQuery {
  if (!isSqlQuery(value)) {
    throw new TypeError(
      `${sink} accepts only sql\`...\` queries (pledgestack-shared), not ${typeof value === 'string' ? 'a raw string' : typeof value}. ` +
        'Interpolate values with ${...} so they become bind parameters.',
    );
  }
  return value;
}

function pushText(parts: SqlPart[], text: string): void {
  if (text.length === 0) return;
  const last = parts[parts.length - 1];
  if (last && last.kind === 'text') parts[parts.length - 1] = { kind: 'text', text: last.text + text };
  else parts.push({ kind: 'text', text });
}

function build(strings: readonly string[], values: readonly unknown[]): SqlQuery {
  const parts: SqlPart[] = [];
  pushText(parts, strings[0] ?? '');
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isSqlQuery(v)) {
      for (const p of v.parts) {
        if (p.kind === 'text') pushText(parts, p.text);
        else parts.push(p);
      }
    } else {
      parts.push({ kind: 'value', value: v });
    }
    pushText(parts, strings[i + 1] ?? '');
  }
  return mint(parts);
}

interface SqlTag {
  (strings: TemplateStringsArray, ...values: unknown[]): SqlQuery;
  /**
   * A validated identifier (table/column name). Each dot-separated part must
   * match `/^[A-Za-z_][A-Za-z0-9_]*$/`; it is quoted for the dialect.
   */
  identifier(name: string): SqlQuery;
  /** Joins fragments with a separator fragment (default `, `). */
  join(fragments: readonly (SqlQuery | unknown)[], separator?: SqlQuery): SqlQuery;
  /** The empty fragment. */
  readonly empty: SqlQuery;
}

/** SQL tagged template: interpolations become bind parameters; nested `sql` fragments compose. */
export const sql: SqlTag = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]): SqlQuery => build(strings, values),
  {
    identifier(name: string): SqlQuery {
      if (typeof name !== 'string') throw new TypeError('sql.identifier: name must be a string');
      const parts = name.split('.');
      for (const p of parts) {
        if (!IDENTIFIER.test(p)) throw new TypeError(`sql.identifier: invalid identifier ${JSON.stringify(name)}`);
      }
      return mint([{ kind: 'ident', parts }]);
    },
    join(fragments: readonly unknown[], separator?: SqlQuery): SqlQuery {
      const sep = separator ?? build([', '], []);
      const strings: string[] = [''];
      const values: unknown[] = [];
      fragments.forEach((f, i) => {
        if (i > 0) {
          values.push(sep);
          strings.push('');
        }
        values.push(f);
        strings.push('');
      });
      return build(strings, values);
    },
    empty: build([''], []),
  },
);

/**
 * Escape hatch: trust `raw` as SQL text with no bind parameters. Listed by
 * `pledge audit`; needs a `// SAFETY:` comment explaining why `raw` cannot
 * contain user input (e.g. a migration file shipped with the app).
 */
export function unsafeSql(raw: string, justification: string): SqlQuery {
  if (typeof raw !== 'string') throw new TypeError('unsafeSql: raw must be a string');
  if (typeof justification !== 'string' || justification.trim().length === 0) {
    throw new TypeError('unsafeSql: a non-empty justification is required');
  }
  return build([raw], []);
}

/**
 * Escape hatch: this query may read or write the rows of every tenant.
 *
 * A query on a table whose schema has a `tenantColumn` is refused when it does
 * not filter by that column. Where that is what you want (a cleanup job, a
 * lookup by a secret token), wrap the finished query and say why. Listed by
 * `pledge audit`, which asks for a `// SAFETY:` comment like for `unsafeSql`.
 *
 * @example
 * // SAFETY: the token is a 256-bit secret; it is what says which tenant this is
 * await db.query(acrossTenants('the invite is found by its secret token', sql`SELECT * FROM invites WHERE token_hash = ${hash}`));
 */
export function acrossTenants(reason: string, query: SqlQuery): SqlQuery {
  if (typeof reason !== 'string' || reason.trim().length === 0) throw new TypeError('acrossTenants: say why the query has to see every tenant');
  return mint(assertSqlQuery(query, 'acrossTenants()').parts, reason.trim());
}

/** True when `query` was wrapped in `acrossTenants()`. */
export function isAcrossTenants(query: SqlQuery): boolean {
  return query[ACROSS_TENANTS] !== undefined;
}
