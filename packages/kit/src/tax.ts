/**
 * Tax and multi-currency helpers on top of `Money` (ROADMAP-2 goal 176).
 *
 * Rates are decimal strings ("0.19", "1.0834"), never floats. Every
 * multiplication is done on bigints and rounded once, with a rounding rule
 * per currency. Totals are built so they cannot drift:
 *
 * - `net + tax === gross` for every line and for the invoice;
 * - the line amounts always add up to the totals: with `perTotal` rounding,
 *   tax is computed once per rate on the summed net and then allocated back
 *   to the lines (largest remainder), never rounded twice;
 * - `convertAll` converts a total once and allocates it over the lines, so
 *   the converted lines add up to the converted total.
 */

import { Money, MoneyError, currencyExponent } from './money';

export type RoundingMode = 'half-even' | 'half-up' | 'half-down' | 'up' | 'down';

export interface RoundingRule {
  mode: RoundingMode;
  /** Round to a multiple of this many minor units (cash rounding), default 1. */
  increment?: number;
}

/**
 * Default rule per currency: banker's rounding (half-even) to the minor
 * unit. Cash rules (e.g. CHF to 0.05) apply only when asked for with
 * `cashRounding(currency)`.
 */
const DEFAULT_RULE: RoundingRule = { mode: 'half-even', increment: 1 };
const CURRENCY_RULES: Record<string, RoundingRule> = {
  // Swiss VAT is rounded commercially (half-up) to the cent.
  CHF: { mode: 'half-up', increment: 1 },
};
const CASH_INCREMENTS: Record<string, number> = { CHF: 5, AUD: 5, CAD: 5, NZD: 10, SEK: 100, NOK: 100, DKK: 50, CZK: 100, HUF: 500 };

/** The rounding rule used for `currency` (override with `options.rounding`). */
export function roundingRule(currency: string): RoundingRule {
  currencyExponent(currency); // validates the code
  return CURRENCY_RULES[currency] ?? DEFAULT_RULE;
}

/** The cash rounding rule for `currency` (smallest coin), half-up. */
export function cashRounding(currency: string): RoundingRule {
  currencyExponent(currency);
  return { mode: 'half-up', increment: CASH_INCREMENTS[currency] ?? 1 };
}

const RATE_RE = /^(\d{1,12})(?:\.(\d{1,12}))?$/;

/** A non-negative decimal rate as an exact fraction `num / den`. */
export function parseRate(rate: string): { num: bigint; den: bigint } {
  if (typeof rate !== 'string') throw new MoneyError('rates are decimal strings such as "0.19", never numbers');
  const m = RATE_RE.exec(rate.trim());
  if (!m) throw new MoneyError(`invalid rate ${JSON.stringify(rate)}`);
  const frac = m[2] ?? '';
  return { num: BigInt(m[1] + frac), den: 10n ** BigInt(frac.length) };
}

/** `num / den` rounded to an integer with `mode` (den > 0). */
export function divRound(num: bigint, den: bigint, mode: RoundingMode): bigint {
  if (den <= 0n) throw new MoneyError('division by a non-positive number');
  const neg = num < 0n;
  const a = neg ? -num : num;
  let q = a / den;
  const r = a - q * den;
  if (r !== 0n) {
    const twice = r * 2n;
    let up: boolean;
    switch (mode) {
      case 'up': up = true; break;
      case 'down': up = false; break;
      case 'half-up': up = twice >= den; break;
      case 'half-down': up = twice > den; break;
      default: up = twice > den || (twice === den && q % 2n === 1n);
    }
    if (up) q += 1n;
  }
  return neg ? -q : q;
}

function roundToIncrement(minor: bigint, rule: RoundingRule): bigint {
  const inc = BigInt(rule.increment ?? 1);
  if (inc <= 1n) return minor;
  return divRound(minor, inc, rule.mode) * inc;
}

/** Rounds `money` to the rule's increment (cash rounding). */
export function roundMoney(money: Money, rule: RoundingRule = roundingRule(money.currency)): Money {
  return Money.fromMinor(roundToIncrement(money.minor, rule), money.currency);
}

/** `money × rate`, rounded once with the currency's rule. */
export function multiplyRate(money: Money, rate: string, rule: RoundingRule = roundingRule(money.currency)): Money {
  const { num, den } = parseRate(rate);
  const inc = BigInt(rule.increment ?? 1);
  return Money.fromMinor(divRound(money.minor * num, den * inc, rule.mode) * inc, money.currency);
}

export interface TaxAmounts {
  net: Money;
  tax: Money;
  gross: Money;
}

/** Tax on a net amount: `{ net, tax, gross }` with `net + tax = gross`. */
export function addTax(net: Money, rate: string, rule?: RoundingRule): TaxAmounts {
  const tax = multiplyRate(net, rate, rule);
  return { net, tax, gross: net.add(tax) };
}

/** Splits a tax-inclusive (gross) amount: `tax = gross × rate / (1 + rate)`. */
export function extractTax(gross: Money, rate: string, rule: RoundingRule = roundingRule(gross.currency)): TaxAmounts {
  const { num, den } = parseRate(rate);
  const tax = Money.fromMinor(divRound(gross.minor * num, den + num, rule.mode), gross.currency);
  return { net: gross.sub(tax), tax, gross };
}

export interface TaxLineInput {
  /** Unit price, net of tax unless `pricesIncludeTax`. */
  unitPrice: Money;
  /** Integer quantity. */
  quantity: number | bigint;
  /** Tax rate as a decimal string, e.g. "0.20" ("0" for exempt). */
  taxRate: string;
  /** Discount on the line, in the same basis as `unitPrice`. */
  discount?: Money;
}

export interface TaxLine extends TaxAmounts {
  taxRate: string;
}

export interface TaxTotals extends TaxAmounts {
  currency: string;
  lines: TaxLine[];
  /** Net, tax and gross per tax rate (rates sorted). */
  byRate: Array<{ rate: string } & TaxAmounts>;
}

export interface TaxOptions {
  /** `perLine` rounds each line's tax; `perTotal` (default) rounds once per rate on the summed net. */
  mode?: 'perLine' | 'perTotal';
  /** Prices are tax-inclusive (B2C). Default false. */
  pricesIncludeTax?: boolean;
  rounding?: RoundingRule;
}

/**
 * Computes invoice totals. Every line and every total satisfies
 * `net + tax = gross`, and the lines always sum to the totals.
 */
export function computeTax(lines: readonly TaxLineInput[], currency: string, options: TaxOptions = {}): TaxTotals {
  const rule = options.rounding ?? roundingRule(currency);
  const mode = options.mode ?? 'perTotal';
  const zero = Money.zero(currency);
  const base = lines.map((l) => {
    if (l.unitPrice.currency !== currency) throw new MoneyError(`line in ${l.unitPrice.currency}, invoice in ${currency}`);
    parseRate(l.taxRate);
    const amount = l.unitPrice.mul(l.quantity).sub(l.discount ?? zero);
    if (amount.isNegative()) throw new MoneyError('a line total cannot be negative (discount larger than the line)');
    return { rate: l.taxRate, amount };
  });

  const out: TaxLine[] = base.map((b) => ({ taxRate: b.rate, net: zero, tax: zero, gross: zero }));
  const rates = [...new Set(base.map((b) => b.rate))].sort();
  for (const rate of rates) {
    const idx = base.map((b, i) => (b.rate === rate ? i : -1)).filter((i) => i >= 0);
    if (mode === 'perLine') {
      for (const i of idx) {
        const t = options.pricesIncludeTax ? extractTax(base[i].amount, rate, rule) : addTax(base[i].amount, rate, rule);
        out[i] = { taxRate: rate, ...t };
      }
      continue;
    }
    const sum = idx.reduce((s, i) => s.add(base[i].amount), zero);
    const total = options.pricesIncludeTax ? extractTax(sum, rate, rule) : addTax(sum, rate, rule);
    // Allocate the rate's tax over its lines in proportion to their amounts.
    const weights = idx.map((i) => base[i].amount.minor);
    const shares = weights.some((w) => w > 0n) ? total.tax.allocate(weights) : idx.map((_, k) => (k === 0 ? total.tax : zero));
    idx.forEach((i, k) => {
      const tax = shares[k];
      out[i] = options.pricesIncludeTax
        ? { taxRate: rate, net: base[i].amount.sub(tax), tax, gross: base[i].amount }
        : { taxRate: rate, net: base[i].amount, tax, gross: base[i].amount.add(tax) };
    });
  }

  const byRate = rates.map((rate) => {
    const ls = out.filter((l) => l.taxRate === rate);
    return {
      rate,
      net: ls.reduce((s, l) => s.add(l.net), zero),
      tax: ls.reduce((s, l) => s.add(l.tax), zero),
      gross: ls.reduce((s, l) => s.add(l.gross), zero),
    };
  });
  return {
    currency,
    lines: out,
    byRate,
    net: out.reduce((s, l) => s.add(l.net), zero),
    tax: out.reduce((s, l) => s.add(l.tax), zero),
    gross: out.reduce((s, l) => s.add(l.gross), zero),
  };
}

export interface ExchangeRate {
  from: string;
  to: string;
  /** Units of `to` per unit of `from`, as a decimal string. */
  rate: string;
}

/** Converts `money` to `rate.to`, adjusting for the currencies' minor units, rounded once. */
export function convert(money: Money, rate: ExchangeRate, rule: RoundingRule = roundingRule(rate.to)): Money {
  if (money.currency !== rate.from) throw new MoneyError(`rate is for ${rate.from}, money is ${money.currency}`);
  const { num, den } = parseRate(rate.rate);
  const shift = currencyExponent(rate.to) - currencyExponent(rate.from);
  const scaledNum = shift >= 0 ? money.minor * num * 10n ** BigInt(shift) : money.minor * num;
  const scaledDen = shift >= 0 ? den : den * 10n ** BigInt(-shift);
  const inc = BigInt(rule.increment ?? 1);
  return Money.fromMinor(divRound(scaledNum, scaledDen * inc, rule.mode) * inc, rate.to);
}

/**
 * Converts several amounts so that they still add up: the total is
 * converted once, then allocated over the amounts in proportion.
 */
export function convertAll(amounts: readonly Money[], rate: ExchangeRate, rule?: RoundingRule): { amounts: Money[]; total: Money } {
  if (amounts.length === 0) return { amounts: [], total: Money.zero(rate.to) };
  const sum = amounts.reduce((s, a) => s.add(a), Money.zero(rate.from));
  const total = convert(sum, rate, rule);
  const weights = amounts.map((a) => (a.minor < 0n ? -a.minor : a.minor));
  if (amounts.some((a) => a.isNegative()) || weights.every((w) => w === 0n)) {
    // Mixed signs: convert one by one and put the rounding difference on the largest line.
    const each = amounts.map((a) => convert(a, rate, rule));
    const diff = total.sub(each.reduce((s, a) => s.add(a), Money.zero(rate.to)));
    const largest = weights.indexOf(weights.reduce((m, w) => (w > m ? w : m), 0n));
    each[largest] = each[largest].add(diff);
    return { amounts: each, total };
  }
  return { amounts: total.allocate(weights), total };
}

/** A table of exchange rates; `rate(from, to)` also answers the inverse pair. */
export function exchangeRates(rates: readonly ExchangeRate[]) {
  const table = new Map<string, ExchangeRate>();
  for (const r of rates) {
    currencyExponent(r.from);
    currencyExponent(r.to);
    parseRate(r.rate);
    table.set(`${r.from}>${r.to}`, r);
  }
  return {
    rate(from: string, to: string): ExchangeRate {
      if (from === to) return { from, to, rate: '1' };
      const r = table.get(`${from}>${to}`);
      if (!r) throw new MoneyError(`no exchange rate ${from} → ${to}`);
      return r;
    },
    convert(money: Money, to: string, rule?: RoundingRule): Money {
      return money.currency === to ? money : convert(money, this.rate(money.currency, to), rule);
    },
  };
}
