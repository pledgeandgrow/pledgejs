/**
 * One schema → DB row, form, validation, API type and URL params
 * (ROADMAP goal 64).
 *
 * ```ts
 * const Order = defineSchema('orders', {
 *   id: f.id(),
 *   customer: f.string({ max: 120 }).label('Customer'),
 *   email: f.email().pii(),
 *   total: f.money('EUR'),
 *   status: f.enum(['open', 'paid', 'refunded'] as const).default('open'),
 * });
 * type OrderRow = InferRow<typeof Order>;     // DB row / API output type
 * type OrderInput = InferInput<typeof Order>; // form / API input type
 * Order.parse(json);                          // API validation
 * Order.parseForm(formData);                  // form validation (string coercion)
 * Order.formFields();                         // <Form> field descriptors
 * Order.createTableSql('postgres');           // DB table
 * Order.searchParams(['status']);             // typed URL filter params
 * ```
 */

import { Money, MoneyError, parseMoney } from './money';
import { defineSearchParams, sp, type SearchParamsDef, type SearchParam } from './search-params';

export type FieldKind =
  | 'id' | 'string' | 'text' | 'email' | 'url' | 'int' | 'number' | 'boolean' | 'date' | 'enum' | 'money';

export interface FieldConfig {
  kind: FieldKind;
  optional: boolean;
  generated: boolean;
  pii: boolean;
  /** Encrypted at rest by the repository (goal 150); implies `pii`. */
  encrypted?: boolean;
  label?: string;
  defaultValue?: unknown;
  min?: number;
  max?: number;
  pattern?: RegExp;
  values?: readonly string[];
  currency?: string;
}

/** Validation outcome for a single field. */
export type FieldResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * A field definition. The type parameters are phantom: `T` is the value
 * type, `O` whether the field may be absent on input, `G` whether the
 * server generates it (ids — excluded from input types and forms).
 */
export class Field<T, O extends boolean = false, G extends boolean = false> {
  declare readonly __type: T;
  declare readonly __optional: O;
  declare readonly __generated: G;
  readonly config: Readonly<FieldConfig>;

  constructor(config: FieldConfig) {
    this.config = Object.freeze({ ...config });
  }

  private with(patch: Partial<FieldConfig>): FieldConfig {
    return { ...this.config, ...patch };
  }

  optional(): Field<T, true, G> {
    return new Field(this.with({ optional: true }));
  }

  /** Marks personal data: redacted in audit diffs and logs. */
  pii(): Field<T, O, G> {
    return new Field(this.with({ pii: true }));
  }

  /**
   * ROADMAP-2 goal 150: encrypted at rest (AES-256-GCM, key id stored with
   * the value) by `createRepository(db, schema, { keyring })`. Implies
   * `.pii()`. Text kinds only; encrypted columns cannot be filtered,
   * searched or sorted on.
   */
  encrypted(): Field<T, O, G> {
    if (!['string', 'text', 'email', 'url'].includes(this.config.kind)) {
      throw new Error(`.encrypted() is for text fields, not ${this.config.kind}`);
    }
    return new Field(this.with({ pii: true, encrypted: true }));
  }

  label(label: string): Field<T, O, G> {
    return new Field(this.with({ label }));
  }

  default(value: T): Field<T, true, G> {
    return new Field(this.with({ defaultValue: value, optional: true }));
  }

  /** Validates an already-typed (JSON/API) value. */
  check(raw: unknown): FieldResult<T> {
    return checkValue(this.config, raw) as FieldResult<T>;
  }

  /** Validates a string from a form post or URL, coercing it first. */
  checkString(raw: string | undefined): FieldResult<T> {
    return checkValue(this.config, coerceString(this.config, raw)) as FieldResult<T>;
  }
}

type Fields = Record<string, Field<unknown, boolean, boolean>>;

interface StringOpts { min?: number; max?: number; pattern?: RegExp }
interface NumberOpts { min?: number; max?: number }

const base = (kind: FieldKind, extra: Partial<FieldConfig> = {}): FieldConfig => ({
  kind, optional: false, generated: false, pii: false, ...extra,
});

/** Field builders. */
export const f = {
  /** Server-generated primary key (string id); never part of input. */
  id: () => new Field<string, false, true>(base('id', { generated: true })),
  string: (o: StringOpts = {}) => new Field<string>(base('string', { max: 255, ...o })),
  text: (o: StringOpts = {}) => new Field<string>(base('text', { max: 10_000, ...o })),
  email: () => new Field<string>(base('email', { max: 254 })),
  url: () => new Field<string>(base('url', { max: 2048 })),
  int: (o: NumberOpts = {}) => new Field<number>(base('int', o)),
  number: (o: NumberOpts = {}) => new Field<number>(base('number', o)),
  boolean: () => new Field<boolean>(base('boolean')),
  date: () => new Field<Date>(base('date')),
  enum: <const V extends readonly string[]>(values: V) => new Field<V[number]>(base('enum', { values })),
  /** Exact money in a fixed currency; floats are rejected at validation. */
  money: (currency: string) => {
    // Validate the code eagerly so a typo fails at definition time.
    Money.zero(currency);
    return new Field<Money>(base('money', { currency }));
  },
};

// ── Type inference ──────────────────────────────────────────────────────────

type ValueOf<F> = F extends Field<infer T, boolean, boolean> ? T : never;
type IsOptional<F> = F extends Field<unknown, infer O, boolean> ? O : false;
type IsGenerated<F> = F extends Field<unknown, boolean, infer G> ? G : false;
type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** The stored/API output shape: every field present (optional ones may be undefined). */
export type InferRow<S> = S extends Schema<infer F>
  ? Simplify<{ [K in keyof F]: IsOptional<F[K]> extends true ? ValueOf<F[K]> | undefined : ValueOf<F[K]> }>
  : never;

/** The input shape (forms, create APIs): generated fields removed, optional keys optional. */
export type InferInput<S> = S extends Schema<infer F>
  ? Simplify<
      { [K in keyof F as IsGenerated<F[K]> extends true ? never : IsOptional<F[K]> extends true ? never : K]: ValueOf<F[K]> } &
      { [K in keyof F as IsGenerated<F[K]> extends true ? never : IsOptional<F[K]> extends true ? K : never]?: ValueOf<F[K]> }
    >
  : never;

// ── Validation ──────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function checkValue(c: FieldConfig, raw: unknown): FieldResult<unknown> {
  if (raw === undefined || raw === null || raw === '') {
    if (c.defaultValue !== undefined) return { ok: true, value: c.defaultValue };
    if (c.optional || c.generated) return { ok: true, value: undefined };
    return { ok: false, error: 'Required' };
  }
  switch (c.kind) {
    case 'id':
      return typeof raw === 'string' && ID_RE.test(raw) ? { ok: true, value: raw } : { ok: false, error: 'Invalid id' };
    case 'string':
    case 'text':
    case 'email':
    case 'url': {
      if (typeof raw !== 'string') return { ok: false, error: 'Expected text' };
      const v = c.kind === 'text' ? raw : raw.trim();
      // NUL is truncated by SQLite drivers and rejected by Postgres: refuse it
      // here instead of storing something other than what was validated.
      if (v.includes('\0')) return { ok: false, error: 'Must not contain NUL characters' };
      if (c.min !== undefined && v.length < c.min) return { ok: false, error: `Must be at least ${c.min} characters` };
      if (c.max !== undefined && v.length > c.max) return { ok: false, error: `Must be at most ${c.max} characters` };
      if (c.pattern && !c.pattern.test(v)) return { ok: false, error: 'Invalid format' };
      if (c.kind === 'email' && !EMAIL_RE.test(v)) return { ok: false, error: 'Invalid email address' };
      if (c.kind === 'url') {
        let u: URL;
        try { u = new URL(v); } catch { return { ok: false, error: 'Invalid URL' }; }
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: 'URL must be http(s)' };
      }
      return { ok: true, value: v };
    }
    case 'int':
    case 'number': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: 'Expected a number' };
      if (c.kind === 'int' && !Number.isSafeInteger(raw)) return { ok: false, error: 'Expected a whole number' };
      if (c.min !== undefined && raw < c.min) return { ok: false, error: `Must be at least ${c.min}` };
      if (c.max !== undefined && raw > c.max) return { ok: false, error: `Must be at most ${c.max}` };
      return { ok: true, value: raw };
    }
    case 'boolean':
      return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, error: 'Expected true or false' };
    case 'date': {
      const d = raw instanceof Date ? raw : typeof raw === 'string' && DATE_RE.test(raw) ? new Date(raw) : null;
      return d && !Number.isNaN(d.getTime()) ? { ok: true, value: d } : { ok: false, error: 'Invalid date' };
    }
    case 'enum':
      return typeof raw === 'string' && c.values!.includes(raw)
        ? { ok: true, value: raw }
        : { ok: false, error: `Must be one of: ${c.values!.join(', ')}` };
    case 'money':
      try {
        return { ok: true, value: parseMoney(raw, c.currency!) };
      } catch (e) {
        return { ok: false, error: e instanceof MoneyError ? e.message : 'Invalid amount' };
      }
  }
}

/** Form/URL values arrive as strings: coerce to the field's JS type first. */
function coerceString(c: FieldConfig, raw: string | undefined): unknown {
  if (c.kind === 'boolean') {
    // An unchecked checkbox is simply absent from the post.
    if (raw === undefined || raw === '' || raw === 'false' || raw === '0' || raw === 'off') return false;
    return raw === 'on' || raw === 'true' || raw === '1' ? true : raw;
  }
  if (raw === undefined) return undefined;
  if (c.kind === 'int' || c.kind === 'number') {
    const t = raw.trim();
    if (t === '') return undefined;
    const n = c.kind === 'int' ? (/^[+-]?\d+$/.test(t) ? Number(t) : NaN) : (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN);
    return Number.isNaN(n) ? raw : n;
  }
  return raw;
}

export type ValidationErrors = Record<string, string>;
export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationErrors };

// ── Form + SQL descriptors ──────────────────────────────────────────────────

export interface FormFieldDescriptor {
  name: string;
  label: string;
  input: 'text' | 'textarea' | 'email' | 'url' | 'number' | 'checkbox' | 'select' | 'date';
  required: boolean;
  pii: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  step?: string;
  options?: readonly string[];
  inputMode?: 'decimal' | 'numeric';
  currency?: string;
  defaultValue?: string;
}

export type SqlDialect = 'postgres' | 'sqlite';

const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** Quotes a validated SQL identifier (schema-defined names only). */
export function quoteIdent(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`invalid SQL identifier: ${JSON.stringify(name)}`);
  return `"${name}"`;
}

function humanize(name: string): string {
  return name.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}

export interface SchemaOptions {
  /** Column holding the tenant id when the table is tenant-scoped (goal 76). */
  tenantColumn?: string;
  /**
   * Column holding the id of the user who owns the row — the data subject
   * for GDPR export/deletion (goal 61, `schemaDataCollector`). May be a
   * schema field or an extra column.
   */
  ownerColumn?: string;
}

export class Schema<F extends Fields = Fields> {
  readonly name: string;
  readonly fields: F;
  readonly options: SchemaOptions;

  constructor(name: string, fields: F, options: SchemaOptions = {}) {
    if (!IDENT_RE.test(name)) throw new Error(`schema name must be a lowercase SQL identifier: ${JSON.stringify(name)}`);
    for (const key of Object.keys(fields)) {
      if (!IDENT_RE.test(key)) throw new Error(`field name must be a lowercase SQL identifier: ${JSON.stringify(key)}`);
    }
    if (options.tenantColumn && !IDENT_RE.test(options.tenantColumn)) throw new Error('invalid tenantColumn');
    if (options.ownerColumn && !IDENT_RE.test(options.ownerColumn)) throw new Error('invalid ownerColumn');
    this.name = name;
    this.fields = fields;
    this.options = options;
  }

  get fieldNames(): Array<keyof F & string> {
    return Object.keys(this.fields) as Array<keyof F & string>;
  }

  /** Names of fields marked `.pii()`. */
  get piiFields(): string[] {
    return this.fieldNames.filter((k) => this.fields[k].config.pii);
  }

  /** Names of fields marked `.encrypted()`. */
  get encryptedFields(): string[] {
    return this.fieldNames.filter((k) => this.fields[k].config.encrypted === true);
  }

  /** Name of the generated primary-key field, if any. */
  get primaryKey(): string | undefined {
    return this.fieldNames.find((k) => this.fields[k].config.kind === 'id');
  }

  private run(
    get: (key: string, field: Field<unknown, boolean, boolean>) => FieldResult<unknown>,
    opts: { partial?: boolean; includeGenerated?: boolean },
    present: (key: string) => boolean,
  ): ParseResult<Record<string, unknown>> {
    const errors: ValidationErrors = {};
    const value: Record<string, unknown> = {};
    for (const key of this.fieldNames) {
      const field = this.fields[key];
      if (field.config.generated && !opts.includeGenerated) continue;
      if (opts.partial && !present(key)) continue;
      const r = get(key, field);
      if (r.ok) {
        if (r.value !== undefined) value[key] = r.value;
      } else errors[key] = r.error;
    }
    return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value };
  }

  /**
   * Validates untrusted JSON input (API bodies). Unknown keys are dropped;
   * generated fields are ignored unless `includeGenerated`.
   */
  parse(input: unknown, opts: { partial?: boolean; includeGenerated?: boolean } = {}): ParseResult<InferInput<Schema<F>>> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return { ok: false, errors: { _: 'Expected an object' } };
    }
    const o = input as Record<string, unknown>;
    return this.run((k, field) => field.check(Object.hasOwn(o, k) ? o[k] : undefined), opts, (k) => Object.hasOwn(o, k)) as ParseResult<InferInput<Schema<F>>>;
  }

  /** Validates a form post (`FormData`, `URLSearchParams` or a plain record of strings). */
  parseForm(
    data: FormData | URLSearchParams | Record<string, string | undefined>,
    opts: { partial?: boolean } = {},
  ): ParseResult<InferInput<Schema<F>>> {
    const get = (k: string): string | undefined => {
      if (typeof (data as URLSearchParams).get === 'function') {
        const v = (data as URLSearchParams).get(k);
        return typeof v === 'string' ? v : undefined;
      }
      const rec = data as Record<string, string | undefined>;
      return Object.hasOwn(rec, k) ? rec[k] : undefined;
    };
    return this.run(
      (k, field) => field.checkString(get(k)),
      opts,
      (k) => get(k) !== undefined || this.fields[k].config.kind === 'boolean',
    ) as ParseResult<InferInput<Schema<F>>>;
  }

  /** Field descriptors for `<Form>` (generated fields omitted). */
  formFields(): FormFieldDescriptor[] {
    return this.fieldNames
      .filter((k) => !this.fields[k].config.generated)
      .map((name) => {
        const c = this.fields[name].config;
        const d: FormFieldDescriptor = {
          name,
          label: c.label ?? humanize(name),
          input: 'text',
          required: !c.optional && c.kind !== 'boolean',
          pii: c.pii,
        };
        if (c.defaultValue !== undefined) d.defaultValue = c.defaultValue instanceof Money ? c.defaultValue.toDecimal() : String(c.defaultValue);
        switch (c.kind) {
          case 'text': d.input = 'textarea'; d.minLength = c.min; d.maxLength = c.max; break;
          case 'email': d.input = 'email'; d.maxLength = c.max; break;
          case 'url': d.input = 'url'; d.maxLength = c.max; break;
          case 'int': d.input = 'number'; d.step = '1'; d.min = c.min; d.max = c.max; d.inputMode = 'numeric'; break;
          case 'number': d.input = 'number'; d.step = 'any'; d.min = c.min; d.max = c.max; break;
          case 'boolean': d.input = 'checkbox'; break;
          case 'date': d.input = 'date'; break;
          case 'enum': d.input = 'select'; d.options = c.values; break;
          // Money is typed as text with a decimal keypad: `type=number` would
          // let the browser round through a float.
          case 'money': d.input = 'text'; d.inputMode = 'decimal'; d.currency = c.currency; break;
          default: d.minLength = c.min; d.maxLength = c.max;
        }
        return d;
      });
  }

  /** `CREATE TABLE` statement for the schema (money as integer minor units). */
  createTableSql(dialect: SqlDialect): string {
    const cols: string[] = [];
    if (this.options.tenantColumn) cols.push(`${quoteIdent(this.options.tenantColumn)} TEXT NOT NULL`);
    const owner = this.options.ownerColumn;
    if (owner && owner !== this.options.tenantColumn && !Object.hasOwn(this.fields, owner)) cols.push(`${quoteIdent(owner)} TEXT NOT NULL`);
    for (const name of this.fieldNames) {
      const c = this.fields[name].config;
      let type: string;
      switch (c.kind) {
        case 'id': type = 'TEXT PRIMARY KEY'; break;
        case 'int': type = dialect === 'postgres' ? 'BIGINT' : 'INTEGER'; break;
        case 'number': type = dialect === 'postgres' ? 'DOUBLE PRECISION' : 'REAL'; break;
        case 'boolean': type = dialect === 'postgres' ? 'BOOLEAN' : 'INTEGER'; break;
        case 'date': type = dialect === 'postgres' ? 'TIMESTAMPTZ' : 'TEXT'; break;
        case 'money': type = dialect === 'postgres' ? 'BIGINT' : 'INTEGER'; break;
        default: type = 'TEXT';
      }
      const nullable = c.kind !== 'id' && !c.optional ? ' NOT NULL' : '';
      cols.push(`${quoteIdent(name)} ${type}${nullable}`);
    }
    return `CREATE TABLE IF NOT EXISTS ${quoteIdent(this.name)} (${cols.join(', ')})`;
  }

  /** Converts a validated value to DB column values. */
  toRow(value: Record<string, unknown>, dialect: SqlDialect): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const name of this.fieldNames) {
      if (!Object.hasOwn(value, name)) continue;
      const v = value[name];
      const kind = this.fields[name].config.kind;
      if (v === undefined || v === null) out[name] = null;
      else if (kind === 'money') out[name] = (v as Money).minor;
      else if (kind === 'date') out[name] = dialect === 'sqlite' ? (v as Date).toISOString() : v;
      else if (kind === 'boolean' && dialect === 'sqlite') out[name] = v ? 1 : 0;
      else out[name] = v;
    }
    return out;
  }

  /** Converts a DB row back to typed values (money from minor units). */
  fromRow(row: Record<string, unknown>): InferRow<Schema<F>> {
    const out: Record<string, unknown> = {};
    for (const name of this.fieldNames) {
      const v = row[name];
      const c = this.fields[name].config;
      if (v === undefined || v === null) out[name] = undefined;
      else if (c.kind === 'money') out[name] = Money.fromMinor(typeof v === 'bigint' ? v : BigInt(v as number | string), c.currency!);
      else if (c.kind === 'date') out[name] = v instanceof Date ? v : new Date(String(v));
      else if (c.kind === 'boolean') out[name] = v === true || v === 1 || v === 1n || v === '1' || v === 't';
      else if (c.kind === 'int' && typeof v === 'bigint') out[name] = Number(v);
      else out[name] = v;
    }
    return out as InferRow<Schema<F>>;
  }

  /**
   * Typed URL params for filtering by the given fields (all optional):
   * enums → enum params, ints → int params, everything else string.
   */
  searchParams<K extends keyof F & string>(keys: readonly K[]): SearchParamsDef<Record<K, SearchParam<string | number | undefined>>> {
    const spec: Record<string, SearchParam<unknown>> = {};
    for (const k of keys) {
      const c = this.fields[k].config;
      spec[k] = c.kind === 'enum' ? sp.enum(c.values!).optional() : c.kind === 'int' ? sp.int().optional() : sp.string().optional();
    }
    return defineSearchParams(spec) as unknown as SearchParamsDef<Record<K, SearchParam<string | number | undefined>>>;
  }
}

/**
 * Any schema, for generic constraints. (`Schema<Fields>` would not accept a
 * concrete `Schema<{ … }>`: `F` appears in parameter positions.)
 */
export type AnySchema = Schema<any>;

export function defineSchema<F extends Fields>(name: string, fields: F, options?: SchemaOptions): Schema<F> {
  return new Schema(name, fields, options);
}
