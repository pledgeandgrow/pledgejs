import { describe, expect, it } from 'vitest';
import { Money, MoneyError, parseMoney } from './money';
import { defineSchema, f } from './schema';

describe('Money (ROADMAP goal 73)', () => {
  it('parses decimal strings exactly and never uses floats', () => {
    const a = Money.of('0.10', 'EUR');
    const b = Money.of('0.20', 'EUR');
    expect(a.add(b).toDecimal()).toBe('0.30');
    expect(a.minor).toBe(10n);
    expect(Money.of('-12.3', 'USD').toDecimal()).toBe('-12.30');
    expect(Money.of('1500', 'JPY').toDecimal()).toBe('1500');
    expect(Money.of('1.234', 'KWD').minor).toBe(1234n);
  });

  it('rejects numbers, too many decimals, bad currencies and float multipliers', () => {
    expect(() => Money.of(0.1 as unknown as string, 'EUR')).toThrow(MoneyError);
    expect(() => Money.of('1.005', 'EUR')).toThrow(/decimal places/);
    expect(() => Money.of('1', 'eur')).toThrow(/ISO 4217/);
    expect(() => Money.of('1e3', 'EUR')).toThrow(/invalid decimal/);
    expect(() => Money.of('1', 'EUR').mul(1.5)).toThrow(/integer/);
    expect(() => Money.fromMinor(1.5, 'EUR')).toThrow(/integer/);
  });

  it('adds, subtracts and multiplies by integers; refuses mixed currencies', () => {
    const price = Money.of('19.99', 'EUR');
    expect(price.mul(3).toDecimal()).toBe('59.97');
    expect(price.sub(Money.of('20', 'EUR')).toDecimal()).toBe('-0.01');
    expect(() => price.add(Money.of('1', 'USD'))).toThrow(/currency mismatch/);
    expect(price.compare(Money.of('20', 'EUR'))).toBe(-1);
    expect(price.equals(Money.fromMinor(1999n, 'EUR'))).toBe(true);
  });

  it('allocates without losing a cent', () => {
    const parts = Money.of('10.00', 'EUR').allocate([1, 1, 1]);
    expect(parts.map((p) => p.toDecimal())).toEqual(['3.34', '3.33', '3.33']);
    expect(parts.reduce((a, b) => a.add(b)).toDecimal()).toBe('10.00');
    expect(Money.of('-0.05', 'EUR').allocate([1, 1]).map((p) => p.toDecimal())).toEqual(['-0.03', '-0.02']);
    expect(Money.of('1.00', 'EUR').allocate([0, 1]).map((p) => p.toDecimal())).toEqual(['0.00', '1.00']);
  });

  it('formats via Intl with the exact decimal and serializes to JSON as a string', () => {
    expect(Money.of('1234.5', 'USD').format('en-US')).toBe('$1,234.50');
    expect(JSON.stringify({ total: Money.of('9.99', 'EUR') })).toBe('{"total":{"amount":"9.99","currency":"EUR"}}');
    expect(String(Money.of('9.99', 'EUR'))).toBe('9.99 EUR');
  });

  it('parseMoney rejects floats in money fields', () => {
    expect(() => parseMoney(19.99, 'EUR')).toThrow(/reject numbers/);
    expect(() => parseMoney({ amount: 19.99, currency: 'EUR' }, 'EUR')).toThrow(/never a number/);
    expect(parseMoney({ amount: '19.99', currency: 'EUR' }, 'EUR').minor).toBe(1999n);
  });

  it('schema money fields reject floats at validation', () => {
    const S = defineSchema('invoices', { total: f.money('EUR') });
    const bad = S.parse({ total: 19.99 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.total).toMatch(/reject numbers/);
    const good = S.parse({ total: '19.99' });
    expect(good.ok && good.value.total.toDecimal()).toBe('19.99');
    expect(() => f.money('euro')).toThrow(/ISO 4217/);
  });
});
