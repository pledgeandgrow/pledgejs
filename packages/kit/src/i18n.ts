/**
 * i18n for apps (ROADMAP-2 goal 175): typed message keys, plurals, and
 * date, number and `Money` formatting per locale.
 *
 * The source locale's messages define the key set. Every other locale must
 * translate every key (a missing key is a type error, and `createI18n`
 * refuses it at run time too), `t()` only accepts known keys, and each
 * message's `{placeholders}` become required, typed parameters.
 *
 * Plurals use the CLDR categories of `Intl.PluralRules`
 * (`zero one two few many other`; `other` is required) and take `count`.
 * Output is plain text: React escapes it when rendered.
 */

import type { Money } from './money';

export interface PluralMessage {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

export type Message = string | PluralMessage;
export type Messages = Record<string, Message>;

type Placeholders<S> = S extends `${string}{${infer P}}${infer Rest}` ? P | Placeholders<Rest> : never;
type PluralText<M> = M extends PluralMessage ? M[keyof M] & string : never;

/** The parameters a message needs. */
export type MessageParams<M> = M extends string
  ? [Placeholders<M>] extends [never] ? undefined : Record<Placeholders<M>, string | number>
  : { count: number } & Record<Exclude<Placeholders<PluralText<M>>, 'count'>, string | number>;

/** A translation of `Base`: every key, same shape (string or plural). */
export type Translation<Base extends Messages> = { readonly [K in keyof Base]: Base[K] extends string ? string : PluralMessage };

type Args<M> = MessageParams<M> extends undefined ? [params?: undefined] : [params: MessageParams<M>];

export interface Translator<Base extends Messages> {
  readonly locale: string;
  <K extends keyof Base & string>(key: K, ...args: Args<Base[K]>): string;
  number(value: number | bigint, options?: Intl.NumberFormatOptions): string;
  percent(value: number, options?: Intl.NumberFormatOptions): string;
  date(value: Date | number, options?: Intl.DateTimeFormatOptions): string;
  money(value: Money, options?: { display?: 'symbol' | 'code' | 'name' }): string;
  relative(value: number, unit: Intl.RelativeTimeFormatUnit): string;
  list(items: readonly string[], type?: 'conjunction' | 'disjunction'): string;
}

export interface I18nOptions<L extends string, Base extends Messages> {
  /** The source locale; its messages define the keys. */
  source: NoInfer<L>;
  messages: { readonly [K in L]: Translation<Base> };
  /** Locale used when negotiation finds nothing (default: `source`). */
  fallback?: NoInfer<L>;
  /** Time zone for `date()` (default UTC, so server output does not depend on the host). */
  timeZone?: string;
}

const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

function interpolate(text: string, params: Record<string, string | number> | undefined, fmtNumber: (n: number) => string): string {
  return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_whole, name: string) => {
    if (!params || !Object.hasOwn(params, name)) throw new Error(`missing parameter "${name}"`);
    const v = params[name];
    return typeof v === 'number' ? fmtNumber(v) : String(v);
  });
}

/**
 * `createI18n({ source: 'en', messages: { en, fr, de } })` where `en` is
 * declared with `defineMessages({...})` and the others are
 * `Translation<typeof en>`.
 */
export function createI18n<const Base extends Messages, L extends string>(base: Base, options: I18nOptions<L, Base>) {
  const locales = Object.keys(options.messages) as L[];
  for (const l of locales) if (!LOCALE_RE.test(l)) throw new Error(`invalid locale ${JSON.stringify(l)}`);
  const keys = Object.keys(base);
  for (const l of locales) {
    const m = options.messages[l] as Record<string, Message>;
    const missing = keys.filter((k) => !Object.hasOwn(m, k) || m[k] === undefined);
    if (missing.length) throw new Error(`locale "${l}" is missing messages: ${missing.join(', ')}`);
    for (const k of keys) {
      if ((typeof base[k] === 'string') !== (typeof m[k] === 'string')) throw new Error(`locale "${l}": message "${k}" must be ${typeof base[k] === 'string' ? 'a string' : 'a plural object'}`);
      if (typeof m[k] === 'object' && typeof (m[k] as PluralMessage).other !== 'string') throw new Error(`locale "${l}": plural "${k}" needs an "other" form`);
    }
  }
  const fallback = options.fallback ?? options.source;
  const timeZone = options.timeZone ?? 'UTC';

  /** Best supported locale for a requested one (`fr-CA` → `fr`), else the fallback. */
  function resolve(requested: string | null | undefined): L {
    if (!requested) return fallback;
    const lower = requested.toLowerCase();
    const exact = locales.find((l) => l.toLowerCase() === lower);
    if (exact) return exact;
    const lang = lower.split('-')[0];
    return locales.find((l) => l.toLowerCase().split('-')[0] === lang) ?? fallback;
  }

  /** Picks a locale from an `Accept-Language` header (q-values honoured). */
  function negotiate(acceptLanguage: string | null | undefined): L {
    const ranked = (acceptLanguage ?? '').slice(0, 512).split(',').map((part, i) => {
      const [tag, ...params] = part.trim().split(';');
      const q = Number(params.find((p) => p.trim().startsWith('q='))?.trim().slice(2) ?? '1');
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, i };
    }).filter((x) => x.tag && x.tag !== '*' && LOCALE_RE.test(x.tag) && x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
    for (const { tag } of ranked) {
      const r = resolve(tag);
      if (r !== fallback || tag.toLowerCase().split('-')[0] === fallback.toLowerCase().split('-')[0]) return r;
    }
    return fallback;
  }

  function translator(requested?: string | null): Translator<Base> {
    const locale = resolve(requested);
    const table = options.messages[locale] as Record<string, Message>;
    const nf = new Intl.NumberFormat(locale);
    const plurals = new Intl.PluralRules(locale);
    const t = ((key: string, params?: Record<string, string | number>) => {
      const msg = Object.hasOwn(table, key) ? table[key] : undefined;
      if (msg === undefined) throw new Error(`unknown message key "${key}"`);
      if (typeof msg === 'string') return interpolate(msg, params, (n) => nf.format(n));
      const count = params?.count;
      if (typeof count !== 'number') throw new Error(`message "${key}" is a plural and needs a numeric "count"`);
      // An exact `zero` form wins for 0 even in languages whose rules call it "other".
      const category = count === 0 && msg.zero !== undefined ? 'zero' : plurals.select(count);
      return interpolate(msg[category as keyof PluralMessage] ?? msg.other, params, (n) => nf.format(n));
    }) as unknown as Translator<Base>;
    Object.defineProperty(t, 'locale', { value: locale });
    t.number = (value, opts) => new Intl.NumberFormat(locale, opts).format(value);
    t.percent = (value, opts) => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2, ...opts }).format(value);
    t.date = (value, opts) => new Intl.DateTimeFormat(locale, { timeZone, ...(opts ?? { dateStyle: 'medium' }) }).format(value);
    t.money = (value, opts) => new Intl.NumberFormat(locale, { style: 'currency', currency: value.currency, currencyDisplay: opts?.display ?? 'symbol' })
      // Exact: Intl formats the decimal string, so no float ever touches the amount.
      .format(value.toDecimal() as unknown as number);
    t.relative = (value, unit) => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(value, unit);
    t.list = (items, type = 'conjunction') => new Intl.ListFormat(locale, { type }).format(items);
    return t;
  }

  return { locales, source: options.source, resolve, negotiate, translator };
}

/** Declares the source messages, keeping literal types for keys and placeholders. */
export function defineMessages<const M extends Messages>(messages: M): M {
  return messages;
}
