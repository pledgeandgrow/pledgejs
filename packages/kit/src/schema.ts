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
  | 'id' | 'string' | 'text' | 'email' | 'url' | 'int' | 'number' | 'boolean' | 'date' | 'enum' | 'money'
  | 'object' | 'array';

export interface FieldConfig {
  kind: FieldKind;
  optional: boolean;
  generated: boolean;
  pii: boolean;
  /** Encrypted at rest by the repository (goal 150); implies `pii`. */
  encrypted?: boolean;
  /** How long the value may be kept, in ms and as written (`'2y'`); see ./field-retention.ts. */
  retainMs?: number;
  retain?: string;
  /** Purposes the value may be read for; see ./purpose.ts. Unset: no purpose limit. */
  purposes?: readonly string[];
  /** Permission needed to read the value; see ./field-visibility.ts. Unset: anyone who can read the row. */
  readPermission?: string;
  /** Permission needed to change the value; enforced by `action()`. Unset: anyone who may run the action. */
  writePermission?: string;
  label?: string;
  defaultValue?: unknown;
  min?: number;
  max?: number;
  pattern?: RegExp;
  values?: readonly string[];
  currency?: string;
  /** `object` fields: the nested fields (ROADMAP-2 goal 133). */
  shape?: Record<string, Field<unknown, boolean, boolean>>;
  /** `array` fields: the item field (`min`/`max` bound the item count). */
  item?: Field<unknown, boolean, boolean>;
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

  /**
   * Keeps the value for at most `duration` (`'30d'`, `'12h'`, `'2y'`) after
   * the row's `retentionColumn` date, then `runFieldRetention()` erases it
   * (sets it to NULL). The field must be `.optional()`, so that an erased row
   * is still a valid row.
   */
  retain(duration: string): Field<T, O, G> {
    return new Field(this.with({ retain: duration, retainMs: parseDuration(duration) }));
  }

  /**
   * Limits what the value may be read for: `readForPurpose(schema, row,
   * purpose)` leaves it out for any purpose not listed here.
   */
  purpose(...purposes: string[]): Field<T, O, G> {
    if (purposes.length === 0) throw new Error('.purpose() needs at least one purpose');
    for (const p of purposes) if (!PURPOSE_RE.test(p)) throw new Error(`invalid purpose ${JSON.stringify(p)} (use lowercase words, e.g. 'billing', 'support.reply')`);
    return new Field(this.with({ purposes: Object.freeze([...new Set(purposes)]) }));
  }

  /**
   * Only viewers holding `permission` receive the value: `defineQuery({ output })`
   * and `readableRow()` leave it out for everyone else, so it never reaches
   * their browser or its cache.
   */
  readable(permission: string): Field<T, O, G> {
    if (!/^[a-z][a-zA-Z0-9_-]*(\.[a-z][a-zA-Z0-9_-]*)*$/.test(permission)) throw new Error(`invalid permission ${JSON.stringify(permission)} for .readable()`);
    return new Field(this.with({ readPermission: permission }));
  }

  /**
   * Only actors holding `permission` may set the value. `action()` answers
   * 403 when anyone else submits it and removes it from the handler's input,
   * and `formFieldsFor()` leaves it out of their form.
   */
  writable(permission: string): Field<T, O, G> {
    if (!/^[a-z][a-zA-Z0-9_-]*(\.[a-z][a-zA-Z0-9_-]*)*$/.test(permission)) throw new Error(`invalid permission ${JSON.stringify(permission)} for .writable()`);
    return new Field(this.with({ writePermission: permission }));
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

const PURPOSE_RE = /^[a-z][a-z0-9]*([._-][a-z0-9]+)*$/;

const DURATION_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000, y: 365 * 86_400_000 };

/** Parses `'30d'`, `'12h'`, `'2y'` (s, m, h, d, w, y) to milliseconds. */
export function parseDuration(value: string): number {
  const m = /^(\d+)\s*([smhdwy])$/.exec(String(value).trim());
  if (!m || Number(m[1]) <= 0) throw new Error(`invalid duration ${JSON.stringify(value)} (use e.g. '30d', '12h', '2y')`);
  return Number(m[1]) * DURATION_MS[m[2]];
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
  /**
   * A nested group of fields (an address), stored as one JSON column.
   * Errors are reported per leaf: `address.city`.
   */
  object: <S extends Fields>(shape: S) => new Field<NestedInput<S>>(base('object', { shape })),
  /**
   * A list (line items), stored as one JSON column. `min`/`max` bound the
   * count (default max 1000); errors per item: `items.2.quantity`, and
   * `items` itself for the count.
   */
  array: <I extends Field<unknown, boolean, boolean>>(item: I, o: { min?: number; max?: number } = {}) =>
    new Field<Array<ValueOf<I>>>(base('array', { item, min: o.min, max: o.max ?? MAX_ARRAY_ITEMS })),
};

/** Upper bound on array items, so a crafted post cannot allocate without limit. */
export const MAX_ARRAY_ITEMS = 1000;

/** Every field, optional ones as optional keys: what an API handler returns (goal 135). */
export type InferOutput<S> = S extends Schema<infer F> ? NestedInput<F> : never;

type NestedInput<S> = Simplify<
  { [K in keyof S as IsOptional<S[K]> extends true ? never : K]: ValueOf<S[K]> } &
  { [K in keyof S as IsOptional<S[K]> extends true ? K : never]?: ValueOf<S[K]> }
>;

type Prev = [never, 0, 1, 2, 3, 4];
/**
 * Every error key a value of type `T` can produce: `customer`,
 * `address.city`, `items`, `items.${number}.quantity` (ROADMAP-2 goal 133).
 */
export type FieldPath<T, D extends number = 4> = [D] extends [never]
  ? never
  : T extends readonly (infer U)[]
    ? `${number}` | (U extends Money | Date ? never : U extends object ? `${number}.${FieldPath<U, Prev[D]>}` : never)
    : T extends Money | Date
      ? never
      : T extends object
        ? { [K in keyof T & string]-?: K | (NonNullable<T[K]> extends Money | Date ? never : NonNullable<T[K]> extends object ? `${K}.${FieldPath<NonNullable<T[K]>, Prev[D]>}` : never) }[keyof T & string]
        : never;

/** Validation errors keyed by typed path, plus `_` for the whole form. */
export type TypedErrors<S> = Partial<Record<FieldPath<InferInput<S>> | '_', string>>;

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
    default: {
      // Nested objects / arrays validate through checkDeep (one error for the whole value here).
      const errors: ValidationErrors = {};
      const value = checkDeep(c, raw, '', errors, false);
      const first = Object.values(errors)[0];
      return first === undefined ? { ok: true, value } : { ok: false, error: first };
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

// ── Nested objects and arrays (ROADMAP-2 goal 133) ───────────────────────────

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Validates a value against a field, recursing into objects and arrays.
 * Leaf errors go to `errors[path]`. `fromForm`: leaves are strings from a
 * post and are coerced first.
 */
function checkDeep(c: FieldConfig, raw: unknown, path: string, errors: ValidationErrors, fromForm: boolean): unknown {
  if (c.kind === 'object') {
    if (raw === undefined || raw === null || raw === '') {
      if (c.optional) return c.defaultValue;
      if (!fromForm) {
        errors[path] = 'Required';
        return undefined;
      }
      raw = {};
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      errors[path] = 'Expected an object';
      return undefined;
    }
    const o = raw as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, field] of Object.entries(c.shape!)) {
      const v = checkDeep(field.config, Object.hasOwn(o, k) ? o[k] : undefined, `${path}.${k}`, errors, fromForm);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (c.kind === 'array') {
    let list: unknown[];
    if (raw === undefined || raw === null || raw === '') list = [];
    else if (Array.isArray(raw)) list = raw;
    else {
      errors[path] = 'Expected a list';
      return undefined;
    }
    if (list.length === 0 && c.optional && c.min === undefined) return c.defaultValue;
    if (c.min !== undefined && list.length < c.min) errors[path] = `Add at least ${c.min} item${c.min === 1 ? '' : 's'}`;
    if (c.max !== undefined && list.length > c.max) {
      errors[path] = `At most ${c.max} items`;
      return undefined;
    }
    return list.map((item, i) => checkDeep(c.item!.config, item, `${path}.${i}`, errors, fromForm));
  }
  const r = checkValue(c, fromForm && (raw === undefined || typeof raw === 'string') ? coerceString(c, raw as string | undefined) : raw);
  if (r.ok) return r.value;
  errors[path] = r.error;
  return undefined;
}

/**
 * Rebuilds nested values from flat form names: `items.0.quantity`,
 * `items[0][quantity]` and `address.city` all work. Prototype keys are
 * dropped; an index above `MAX_ARRAY_ITEMS` is refused.
 */
export function unflattenForm(entries: Iterable<[string, string]>, prefix: string): { value: unknown; tooMany: boolean } {
  const root: Record<string, unknown> = {};
  let tooMany = false;
  for (const [name, v] of entries) {
    if (name !== prefix && !name.startsWith(`${prefix}.`) && !name.startsWith(`${prefix}[`)) continue;
    const parts = name.slice(prefix.length).match(/[^.[\]]+/g) ?? [];
    let node: Record<string, unknown> = root;
    let key = 'v';
    let ok = true;
    for (const part of parts) {
      if (UNSAFE_KEYS.has(part)) {
        ok = false;
        break;
      }
      if (/^\d+$/.test(part) && Number(part) >= MAX_ARRAY_ITEMS) {
        tooMany = true;
        ok = false;
        break;
      }
      const next = (node[key] ??= {}) as Record<string, unknown>;
      if (typeof next !== 'object') {
        ok = false;
        break;
      }
      node = next;
      key = part;
    }
    if (ok) node[key] = v;
  }
  // Objects whose keys are all indexes become arrays (holes dropped).
  const fix = (n: unknown): unknown => {
    if (!n || typeof n !== 'object') return n;
    const o = n as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length && keys.every((k) => /^\d+$/.test(k))) {
      return keys.map(Number).sort((a, b) => a - b).map((k) => fix(o[String(k)]));
    }
    return Object.fromEntries(keys.map((k) => [k, fix(o[k])]));
  };
  return { value: fix(root.v), tooMany };
}

function serializeDeep(v: unknown): unknown {
  if (v instanceof Money) return v.toDecimal();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(serializeDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, serializeDeep(x)]));
  return v;
}

function reviveDeep(c: FieldConfig, v: unknown): unknown {
  if (v === undefined || v === null) return undefined;
  if (c.kind === 'object' && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.entries(c.shape!).map(([k, field]) => [k, reviveDeep(field.config, o[k])]));
  }
  if (c.kind === 'array' && Array.isArray(v)) return v.map((x) => reviveDeep(c.item!.config, x));
  if (c.kind === 'money') return parseMoney(String(v), c.currency!);
  if (c.kind === 'date') return new Date(String(v));
  return v;
}

const isComposite = (c: FieldConfig) => c.kind === 'object' || c.kind === 'array';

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

/** One table column, from `schema.tableColumns()`. Assignable to `<DataTable columns>`. */
export interface ColumnDescriptor {
  key: string;
  label: string;
  sortable: boolean;
  kind: FieldKind;
  pii: boolean;
  currency?: string;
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
  /**
   * The `f.date()` field that `.retain()` periods count from (usually the
   * creation date). Required when any field has `.retain()`.
   */
  retentionColumn?: string;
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
    const retained = Object.keys(fields).filter((k) => fields[k].config.retainMs !== undefined);
    if (retained.length) {
      const col = options.retentionColumn;
      if (!col) throw new Error(`${name}: ${retained.join(', ')} use .retain(), so the schema needs { retentionColumn } (the f.date() field the period counts from)`);
      if (!Object.hasOwn(fields, col) || fields[col].config.kind !== 'date') throw new Error(`${name}: retentionColumn ${JSON.stringify(col)} must be an f.date() field of the schema`);
      if (fields[col].config.retainMs !== undefined) throw new Error(`${name}: retentionColumn ${JSON.stringify(col)} cannot itself use .retain()`);
      for (const k of retained) {
        if (!fields[k].config.optional) throw new Error(`${name}.${k}: .retain() needs .optional(), because the value is erased (set to NULL) when the period ends`);
      }
    }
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

  /** Names of fields with a `.retain()` period. */
  get retainedFields(): string[] {
    return this.fieldNames.filter((k) => this.fields[k].config.retainMs !== undefined);
  }

  /** Names of fields limited to purposes with `.purpose()`. */
  get purposeFields(): string[] {
    return this.fieldNames.filter((k) => this.fields[k].config.purposes !== undefined);
  }

  /** Names of fields with a `.readable()` permission. */
  get restrictedFields(): string[] {
    return this.fieldNames.filter((k) => this.fields[k].config.readPermission !== undefined);
  }

  /** Names of fields with a `.writable()` permission. */
  get writeRestrictedFields(): string[] {
    return this.fieldNames.filter((k) => this.fields[k].config.writePermission !== undefined);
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
    opts: { partial?: boolean; includeGenerated?: boolean; omit?: readonly string[] },
    present: (key: string) => boolean,
    deep?: (key: string, field: Field<unknown, boolean, boolean>, errors: ValidationErrors) => unknown,
  ): ParseResult<Record<string, unknown>> {
    const errors: ValidationErrors = {};
    const value: Record<string, unknown> = {};
    for (const key of this.fieldNames) {
      const field = this.fields[key];
      if (field.config.generated && !opts.includeGenerated) continue;
      // `omit`: fields the caller may not set are neither read nor required.
      if (opts.omit?.includes(key)) continue;
      if (opts.partial && !present(key)) continue;
      if (isComposite(field.config) && deep) {
        const v = deep(key, field, errors);
        if (v !== undefined) value[key] = v;
        continue;
      }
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
  parse(input: unknown, opts: { partial?: boolean; includeGenerated?: boolean; omit?: readonly string[] } = {}): ParseResult<InferInput<Schema<F>>> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return { ok: false, errors: { _: 'Expected an object' } };
    }
    const o = input as Record<string, unknown>;
    return this.run(
      (k, field) => field.check(Object.hasOwn(o, k) ? o[k] : undefined),
      opts,
      (k) => Object.hasOwn(o, k),
      (k, field, errors) => checkDeep(field.config, Object.hasOwn(o, k) ? o[k] : undefined, k, errors, false),
    ) as ParseResult<InferInput<Schema<F>>>;
  }

  /** Validates a form post (`FormData`, `URLSearchParams` or a plain record of strings). */
  parseForm(
    data: FormData | URLSearchParams | Record<string, string | undefined>,
    opts: { partial?: boolean; omit?: readonly string[] } = {},
  ): ParseResult<InferInput<Schema<F>>> {
    const get = (k: string): string | undefined => {
      if (typeof (data as URLSearchParams).get === 'function') {
        const v = (data as URLSearchParams).get(k);
        return typeof v === 'string' ? v : undefined;
      }
      const rec = data as Record<string, string | undefined>;
      return Object.hasOwn(rec, k) ? rec[k] : undefined;
    };
    const entries = (): Array<[string, string]> =>
      typeof (data as URLSearchParams).entries === 'function' && typeof (data as URLSearchParams).get === 'function'
        ? [...(data as URLSearchParams).entries()].filter((e): e is [string, string] => typeof e[1] === 'string')
        : Object.entries(data as Record<string, string | undefined>).filter((e): e is [string, string] => typeof e[1] === 'string');
    const nested = (k: string) => entries().some(([n]) => n.startsWith(`${k}.`) || n.startsWith(`${k}[`));
    return this.run(
      (k, field) => field.checkString(get(k)),
      opts,
      (k) => get(k) !== undefined || this.fields[k].config.kind === 'boolean' || (isComposite(this.fields[k].config) && nested(k)),
      (k, field, errors) => {
        const { value, tooMany } = unflattenForm(entries(), k);
        if (tooMany) {
          errors[k] = `At most ${field.config.max ?? MAX_ARRAY_ITEMS} items`;
          return undefined;
        }
        return checkDeep(field.config, value, k, errors, true);
      },
    ) as ParseResult<InferInput<Schema<F>>>;
  }

  /** Field descriptors for `<Form>` (generated fields omitted). */
  formFields(): FormFieldDescriptor[] {
    return this.fieldNames
      // Nested objects and arrays are rendered with <FieldArray> / fieldName().
      .filter((k) => !this.fields[k].config.generated && !isComposite(this.fields[k].config))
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

  /**
   * Column descriptors for `<DataTable>`: label, kind and whether the
   * repository can sort on it. Nested objects and arrays are left out, and
   * so are `.encrypted()` fields, which cannot be sorted or searched.
   */
  tableColumns(): ColumnDescriptor[] {
    return this.fieldNames
      .filter((k) => !isComposite(this.fields[k].config) && this.fields[k].config.encrypted !== true)
      .map((key) => {
        const c = this.fields[key].config;
        const d: ColumnDescriptor = { key, label: c.label ?? humanize(key), sortable: true, kind: c.kind, pii: c.pii };
        if (c.currency) d.currency = c.currency;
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
        case 'object':
        case 'array': type = dialect === 'postgres' ? 'JSONB' : 'TEXT'; break;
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
      else if (kind === 'object' || kind === 'array') out[name] = JSON.stringify(serializeDeep(v));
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
      else if (c.kind === 'object' || c.kind === 'array') out[name] = reviveDeep(c, typeof v === 'string' ? JSON.parse(v) : v);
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
