/**
 * `Money` — exact decimal money (ROADMAP goal 73).
 *
 * Amounts are stored as a `bigint` count of minor units (cents, pence…)
 * together with an ISO 4217 currency code. Floats never enter the type:
 * constructors take decimal strings or integer minor units, multiplication
 * takes integers only, and splitting uses `allocate` so no cent is lost.
 */

const CURRENCY_RE = /^[A-Z]{3}$/;

/** Minor-unit exponents that differ from the default of 2. */
const EXPONENTS: Record<string, number> = {
  BHD: 3, BIF: 0, CLF: 4, CLP: 0, DJF: 0, GNF: 0, IQD: 3, ISK: 0, JOD: 3, JPY: 0,
  KMF: 0, KRW: 0, KWD: 3, LYD: 3, OMR: 3, PYG: 0, RWF: 0, TND: 3, UGX: 0, UYI: 0,
  UYW: 4, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
};

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

/** Number of decimal places of `currency`'s minor unit. */
export function currencyExponent(currency: string): number {
  assertCurrency(currency);
  return EXPONENTS[currency] ?? 2;
}

function assertCurrency(currency: string): void {
  if (typeof currency !== 'string' || !CURRENCY_RE.test(currency)) {
    throw new MoneyError(`invalid ISO 4217 currency code: ${JSON.stringify(currency)}`);
  }
}

function toIntegerBigint(n: bigint | number, what: string): bigint {
  if (typeof n === 'bigint') return n;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
    throw new MoneyError(`${what} must be an integer (got ${String(n)}); floats are not allowed in money arithmetic`);
  }
  return BigInt(n);
}

const DECIMAL_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

export class Money {
  readonly minor: bigint;
  readonly currency: string;

  private constructor(minor: bigint, currency: string) {
    this.minor = minor;
    this.currency = currency;
    Object.freeze(this);
  }

  /** From integer minor units (`Money.fromMinor(1999n, 'EUR')` is €19.99). */
  static fromMinor(minor: bigint | number, currency: string): Money {
    assertCurrency(currency);
    return new Money(toIntegerBigint(minor, 'minor units'), currency);
  }

  /**
   * From a decimal string (`Money.of('19.99', 'EUR')`). Rejects numbers —
   * `0.1 + 0.2` is how invoices end up a cent off — and rejects more decimal
   * places than the currency has.
   */
  static of(amount: string, currency: string): Money {
    if (typeof amount !== 'string') {
      throw new MoneyError('Money.of takes a decimal string (e.g. "19.99"), never a number');
    }
    assertCurrency(currency);
    const m = DECIMAL_RE.exec(amount.trim());
    if (!m) throw new MoneyError(`invalid decimal amount: ${JSON.stringify(amount)}`);
    const exp = currencyExponent(currency);
    const frac = m[3] ?? '';
    if (frac.length > exp) {
      throw new MoneyError(`${amount} has more than ${exp} decimal places for ${currency}`);
    }
    const minor = BigInt(m[2] + frac.padEnd(exp, '0'));
    return new Money(m[1] === '-' ? -minor : minor, currency);
  }

  static zero(currency: string): Money {
    return Money.fromMinor(0n, currency);
  }

  static isMoney(v: unknown): v is Money {
    return v instanceof Money;
  }

  private same(other: Money): void {
    if (!(other instanceof Money)) throw new MoneyError('expected a Money value');
    if (other.currency !== this.currency) {
      throw new MoneyError(`currency mismatch: ${this.currency} vs ${other.currency}`);
    }
  }

  add(other: Money): Money {
    this.same(other);
    return new Money(this.minor + other.minor, this.currency);
  }

  sub(other: Money): Money {
    this.same(other);
    return new Money(this.minor - other.minor, this.currency);
  }

  /** Multiply by an integer quantity (floats rejected). */
  mul(factor: bigint | number): Money {
    return new Money(this.minor * toIntegerBigint(factor, 'multiplier'), this.currency);
  }

  negate(): Money {
    return new Money(-this.minor, this.currency);
  }

  /**
   * Split by integer ratios without losing minor units: the remainder is
   * handed out one unit at a time from the first share.
   * `Money.of('10.00','EUR').allocate([1,1,1])` → 3.34, 3.33, 3.33.
   */
  allocate(ratios: Array<bigint | number>): Money[] {
    if (ratios.length === 0) throw new MoneyError('allocate needs at least one ratio');
    const rs = ratios.map((r) => toIntegerBigint(r, 'ratio'));
    if (rs.some((r) => r < 0n)) throw new MoneyError('ratios must be non-negative');
    const total = rs.reduce((a, b) => a + b, 0n);
    if (total === 0n) throw new MoneyError('ratios must not all be zero');
    const sign = this.minor < 0n ? -1n : 1n;
    const abs = this.minor * sign;
    const shares = rs.map((r) => (abs * r) / total);
    let remainder = abs - shares.reduce((a, b) => a + b, 0n);
    for (let i = 0; remainder > 0n; i = (i + 1) % shares.length) {
      if (rs[i] === 0n) continue;
      shares[i] += 1n;
      remainder -= 1n;
    }
    return shares.map((s) => new Money(s * sign, this.currency));
  }

  compare(other: Money): -1 | 0 | 1 {
    this.same(other);
    return this.minor < other.minor ? -1 : this.minor > other.minor ? 1 : 0;
  }

  equals(other: Money): boolean {
    return other instanceof Money && other.currency === this.currency && other.minor === this.minor;
  }

  isZero(): boolean {
    return this.minor === 0n;
  }

  isNegative(): boolean {
    return this.minor < 0n;
  }

  /** Exact decimal string, e.g. "-12.30". */
  toDecimal(): string {
    const exp = currencyExponent(this.currency);
    const neg = this.minor < 0n;
    const digits = (neg ? -this.minor : this.minor).toString().padStart(exp + 1, '0');
    const int = exp === 0 ? digits : digits.slice(0, -exp);
    const frac = exp === 0 ? '' : `.${digits.slice(-exp)}`;
    return `${neg ? '-' : ''}${int}${frac}`;
  }

  /** Locale formatting via `Intl.NumberFormat` fed the exact decimal string. */
  format(locale = 'en-US'): string {
    const nf = new Intl.NumberFormat(locale, { style: 'currency', currency: this.currency });
    // Intl.NumberFormat accepts decimal strings exactly (ES2023); the cast
    // keeps older lib typings happy.
    return nf.format(this.toDecimal() as unknown as number);
  }

  toString(): string {
    return `${this.toDecimal()} ${this.currency}`;
  }

  toJSON(): { amount: string; currency: string } {
    return { amount: this.toDecimal(), currency: this.currency };
  }
}

/**
 * Parses an untrusted money value: a `Money`, a decimal string (with the
 * expected currency), or `{ amount: "12.34", currency: "EUR" }`. Numbers are
 * always rejected — that is the point.
 */
export function parseMoney(raw: unknown, currency: string): Money {
  if (raw instanceof Money) {
    if (raw.currency !== currency) throw new MoneyError(`expected ${currency}, got ${raw.currency}`);
    return raw;
  }
  if (typeof raw === 'number' || typeof raw === 'bigint') {
    throw new MoneyError('money fields reject numbers (floats lose cents); send a decimal string such as "19.99"');
  }
  if (typeof raw === 'string') return Money.of(raw, currency);
  if (raw && typeof raw === 'object') {
    const o = raw as { amount?: unknown; currency?: unknown };
    if (o.currency !== currency) throw new MoneyError(`expected ${currency}, got ${String(o.currency)}`);
    if (typeof o.amount !== 'string') {
      throw new MoneyError('money.amount must be a decimal string, never a number');
    }
    return Money.of(o.amount, currency);
  }
  throw new MoneyError('expected a money value');
}
