/**
 * Validated, typed search params (ROADMAP goal 69) — TanStack-Router-style
 * URL state for every page.
 *
 * ```ts
 * const Params = defineSearchParams({
 *   page: sp.int({ min: 1 }).default(1),
 *   sort: sp.enum(['name', 'created'] as const).default('created'),
 *   q: sp.string().default(''),
 * });
 * const { page, sort, q } = Params.parse(url.searchParams); // never throws
 * Params.href('/orders', { page: 2 });                     // "/orders?page=2"
 * ```
 *
 * Invalid or missing values fall back to the default (or `undefined` for
 * optional params) — a hand-edited URL can't crash a page or reach a query
 * with an unexpected type. Defaults are omitted when serializing, so URLs
 * stay short and canonical.
 */

export interface SearchParam<T> {
  readonly kind: 'string' | 'int' | 'number' | 'boolean' | 'enum' | 'date' | 'array';
  /** Decodes one or more raw values; returns `undefined` when invalid. */
  decode(raw: string[]): T | undefined;
  encode(value: T): string[];
  readonly fallback: T;
  optional(): SearchParam<T | undefined>;
  default(value: NonNullable<T>): SearchParam<NonNullable<T>>;
}

const MAX_PARAM_LENGTH = 1024;
const MAX_ARRAY_ITEMS = 50;

function param<T>(
  kind: SearchParam<T>['kind'],
  decodeOne: (raw: string) => T | undefined,
  encodeOne: (value: T) => string,
  fallback: T,
): SearchParam<T> {
  const self: SearchParam<T> = {
    kind,
    fallback,
    decode(raw) {
      const last = raw[raw.length - 1];
      if (last === undefined || last.length > MAX_PARAM_LENGTH) return undefined;
      return decodeOne(last);
    },
    encode: (v) => (v === undefined ? [] : [encodeOne(v)]),
    optional: () => param<T | undefined>(kind, decodeOne, encodeOne as (v: T | undefined) => string, undefined),
    default: (value) => param<NonNullable<T>>(kind, decodeOne as (r: string) => NonNullable<T> | undefined, encodeOne, value),
  };
  return self;
}

export interface NumberParamOpts { min?: number; max?: number }

function inRange(n: number, o: NumberParamOpts): boolean {
  return (o.min === undefined || n >= o.min) && (o.max === undefined || n <= o.max);
}

/** Search-param builders. A param without `.default()`/`.optional()` falls back to its zero value. */
export const sp = {
  string: (o: { max?: number } = {}) =>
    param<string>('string', (r) => (o.max !== undefined && r.length > o.max ? undefined : r), (v) => v, ''),
  int: (o: NumberParamOpts = {}) =>
    param<number>('int', (r) => {
      if (!/^-?\d{1,15}$/.test(r)) return undefined;
      const n = Number(r);
      return inRange(n, o) ? n : undefined;
    }, (v) => String(v), o.min !== undefined && o.min > 0 ? o.min : 0),
  number: (o: NumberParamOpts = {}) =>
    param<number>('number', (r) => {
      if (!/^-?(\d+\.?\d*|\.\d+)$/.test(r)) return undefined;
      const n = Number(r);
      return Number.isFinite(n) && inRange(n, o) ? n : undefined;
    }, (v) => String(v), 0),
  boolean: () =>
    param<boolean>('boolean', (r) => (r === 'true' || r === '1' ? true : r === 'false' || r === '0' ? false : undefined), (v) => (v ? 'true' : 'false'), false),
  enum: <const V extends readonly string[]>(values: V) =>
    param<V[number]>('enum', (r) => (values.includes(r) ? r : undefined), (v) => v, values[0]),
  date: () =>
    param<Date | undefined>('date', (r) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r)) return undefined;
      const d = new Date(`${r}T00:00:00Z`);
      return Number.isNaN(d.getTime()) ? undefined : d;
    }, (v) => (v as Date).toISOString().slice(0, 10), undefined),
  /** Repeated key (`?tag=a&tag=b`); invalid items are dropped. */
  array: <T>(item: SearchParam<T>) => {
    const self: SearchParam<T[]> = {
      kind: 'array',
      fallback: [],
      decode: (raw) => raw.slice(0, MAX_ARRAY_ITEMS).map((r) => item.decode([r])).filter((v): v is T => v !== undefined),
      encode: (vs) => vs.flatMap((v) => item.encode(v)),
      optional: () => self as unknown as SearchParam<T[] | undefined>,
      default: (value) => ({ ...self, fallback: value }) as SearchParam<NonNullable<T[]>>,
    };
    return self;
  },
};

type Spec = Record<string, SearchParam<unknown>>;
export type InferSearchParams<S extends Spec> = { [K in keyof S]: S[K] extends SearchParam<infer T> ? T : never };

export type SearchInput = URLSearchParams | string | Record<string, string | string[] | undefined>;

function toSearchParams(input: SearchInput): URLSearchParams {
  if (input instanceof URLSearchParams) return input;
  if (typeof input === 'string') return new URLSearchParams(input.startsWith('?') ? input.slice(1) : input);
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    for (const item of Array.isArray(v) ? v : [v]) out.append(k, item);
  }
  return out;
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  return a === b;
}

export interface SearchParamsDef<S extends Spec> {
  readonly spec: S;
  /** Parses a URL's params; invalid values become the default. Never throws. */
  parse(input: SearchInput): InferSearchParams<S>;
  /** Serializes to a query string (no leading `?`), omitting defaults and unknown keys. */
  serialize(values: Partial<InferSearchParams<S>>): string;
  /** `pathname` plus the serialized query. */
  href(pathname: string, values: Partial<InferSearchParams<S>>): string;
  /** Applies a patch to the current values (e.g. a sort click). */
  merge(current: InferSearchParams<S>, patch: Partial<InferSearchParams<S>>): InferSearchParams<S>;
}

export function defineSearchParams<S extends Spec>(spec: S): SearchParamsDef<S> {
  const keys = Object.keys(spec);
  const def: SearchParamsDef<S> = {
    spec,
    parse(input) {
      const params = toSearchParams(input);
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        const p = spec[key];
        const raw = params.getAll(key);
        const decoded = raw.length ? p.decode(raw) : undefined;
        out[key] = decoded === undefined || (Array.isArray(decoded) && decoded.length === 0 && raw.length === 0) ? p.fallback : decoded;
      }
      return out as InferSearchParams<S>;
    },
    serialize(values) {
      const out = new URLSearchParams();
      for (const key of keys) {
        if (!Object.hasOwn(values, key)) continue;
        const v = (values as Record<string, unknown>)[key];
        const p = spec[key];
        if (v === undefined || same(v, p.fallback)) continue;
        for (const enc of p.encode(v)) out.append(key, enc);
      }
      return out.toString();
    },
    href(pathname, values) {
      const q = def.serialize(values);
      return q ? `${pathname}?${q}` : pathname;
    },
    merge(current, patch) {
      return { ...current, ...patch };
    },
  };
  return def;
}
