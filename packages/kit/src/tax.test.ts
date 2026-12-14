import { describe, expect, it } from 'vitest';
import { FUZZ_RUNS, FUZZ_SEED, Rng } from '../../../test/fuzz';
import { Money } from './money';
import {
  addTax, cashRounding, computeTax, convert, convertAll, divRound, exchangeRates, extractTax, multiplyRate, parseRate, roundMoney, roundingRule,
  type TaxLineInput,
} from './tax';

const eur = (s: string) => Money.of(s, 'EUR');

describe('tax and multi-currency (ROADMAP-2 goal 176)', () => {
  it('rounds with every mode, on bigints', () => {
    expect(divRound(25n, 10n, 'half-even')).toBe(2n);
    expect(divRound(35n, 10n, 'half-even')).toBe(4n);
    expect(divRound(25n, 10n, 'half-up')).toBe(3n);
    expect(divRound(25n, 10n, 'half-down')).toBe(2n);
    expect(divRound(21n, 10n, 'up')).toBe(3n);
    expect(divRound(29n, 10n, 'down')).toBe(2n);
    expect(divRound(-25n, 10n, 'half-up')).toBe(-3n);
    expect(() => divRound(1n, 0n, 'up')).toThrow();
  });

  it('takes rates as decimal strings only', () => {
    expect(parseRate('0.19')).toEqual({ num: 19n, den: 100n });
    expect(() => parseRate(0.19 as unknown as string)).toThrow(/never numbers/);
    expect(() => parseRate('-0.1')).toThrow();
    expect(() => parseRate('1e3')).toThrow();
  });

  it('has a rounding rule per currency and cash rounding', () => {
    expect(roundingRule('EUR').mode).toBe('half-even');
    expect(roundingRule('CHF').mode).toBe('half-up');
    expect(roundMoney(Money.of('10.03', 'CHF'), cashRounding('CHF')).toDecimal()).toBe('10.05');
    expect(roundMoney(Money.of('10.02', 'CHF'), cashRounding('CHF')).toDecimal()).toBe('10.00');
    expect(roundMoney(eur('1.01'), cashRounding('EUR')).toDecimal()).toBe('1.01');
    expect(() => roundingRule('euro')).toThrow();
  });

  it('adds and extracts tax exactly', () => {
    expect(addTax(eur('10.00'), '0.19')).toMatchObject({ tax: eur('1.90'), gross: eur('11.90') });
    // 0.125 → half-even rounds to 0.12, half-up to 0.13
    expect(multiplyRate(eur('1.25'), '0.1').toDecimal()).toBe('0.12');
    expect(multiplyRate(Money.of('1.25', 'CHF'), '0.1').toDecimal()).toBe('0.13');
    const inc = extractTax(eur('11.90'), '0.19');
    expect(inc.tax.toDecimal()).toBe('1.90');
    expect(inc.net.add(inc.tax).equals(inc.gross)).toBe(true);
    expect(multiplyRate(Money.of('100', 'JPY'), '0.08').toDecimal()).toBe('8');
  });

  it('computes invoice totals per rate (per line and per total)', () => {
    const lines: TaxLineInput[] = [
      { unitPrice: eur('0.99'), quantity: 3, taxRate: '0.19' },
      { unitPrice: eur('0.99'), quantity: 3, taxRate: '0.19' },
      { unitPrice: eur('12.00'), quantity: 1, taxRate: '0.07', discount: eur('2.00') },
    ];
    const perTotal = computeTax(lines, 'EUR');
    expect(perTotal.byRate.map((r) => [r.rate, r.net.toDecimal(), r.tax.toDecimal()])).toEqual([['0.07', '10.00', '0.70'], ['0.19', '5.94', '1.13']]);
    expect(perTotal.gross.toDecimal()).toBe('17.77');
    const perLine = computeTax(lines, 'EUR', { mode: 'perLine' });
    // 2.97 × 0.19 = 0.5643 → 0.56 twice: per-line rounding differs, both are internally consistent.
    expect(perLine.tax.toDecimal()).toBe('1.82');
    expect(() => computeTax([{ unitPrice: Money.of('1', 'USD'), quantity: 1, taxRate: '0' }], 'EUR')).toThrow(/USD/);
    expect(() => computeTax([{ unitPrice: eur('1'), quantity: 1, taxRate: '0', discount: eur('2') }], 'EUR')).toThrow(/negative/);
    const inclusive = computeTax([{ unitPrice: eur('11.90'), quantity: 2, taxRate: '0.19' }], 'EUR', { pricesIncludeTax: true });
    expect(inclusive).toMatchObject({ net: eur('20.00'), tax: eur('3.80'), gross: eur('23.80') });
  });

  it('converts between currencies with different minor units', () => {
    const rates = exchangeRates([{ from: 'EUR', to: 'JPY', rate: '161.235' }, { from: 'JPY', to: 'KWD', rate: '0.00198' }]);
    expect(rates.convert(eur('10.00'), 'JPY').toDecimal()).toBe('1612');
    expect(rates.convert(Money.of('1000', 'JPY'), 'KWD').toDecimal()).toBe('1.980');
    expect(convert(Money.of('1.000', 'KWD'), { from: 'KWD', to: 'EUR', rate: '2.9' }).toDecimal()).toBe('2.90');
    expect(rates.convert(eur('1'), 'EUR').toDecimal()).toBe('1.00');
    expect(() => rates.rate('EUR', 'USD')).toThrow(/no exchange rate/);
    expect(() => convert(eur('1'), { from: 'USD', to: 'EUR', rate: '1' })).toThrow();
    expect(convertAll([], { from: 'EUR', to: 'USD', rate: '1.1' }).total.toDecimal()).toBe('0.00');
  });

  it(`property: totals never drift (${FUZZ_RUNS} invoices, FUZZ_SEED=${FUZZ_SEED})`, () => {
    const rng = new Rng(FUZZ_SEED);
    const currencies = ['EUR', 'JPY', 'KWD', 'CHF', 'USD'];
    const rates = ['0', '0.05', '0.07', '0.077', '0.19', '0.2', '0.255'];
    for (let run = 0; run < FUZZ_RUNS; run++) {
      const currency = rng.pick(currencies);
      const lines: TaxLineInput[] = rng.array(1, 12, () => {
        const unitPrice = Money.fromMinor(rng.int(0, 500_000), currency);
        const quantity = rng.int(1, 40);
        const max = unitPrice.minor * BigInt(quantity);
        const discount = rng.bool(0.3) ? Money.fromMinor(BigInt(rng.int(0, Number(max))), currency) : undefined;
        return { unitPrice, quantity, taxRate: rng.pick(rates), discount };
      });
      for (const mode of ['perLine', 'perTotal'] as const) {
        for (const pricesIncludeTax of [false, true]) {
          const t = computeTax(lines, currency, { mode, pricesIncludeTax });
          const where = `seed ${FUZZ_SEED} run ${run} ${mode} incl=${pricesIncludeTax}`;
          const sum = (pick: (l: { net: Money; tax: Money; gross: Money }) => Money, xs: Array<{ net: Money; tax: Money; gross: Money }>) =>
            xs.reduce((s, l) => s.add(pick(l)), Money.zero(currency));
          expect(t.net.add(t.tax).equals(t.gross), where).toBe(true);
          for (const l of t.lines) expect(l.net.add(l.tax).equals(l.gross), where).toBe(true);
          expect(sum((l) => l.gross, t.lines).equals(t.gross), where).toBe(true);
          expect(sum((l) => l.tax, t.byRate).equals(t.tax), where).toBe(true);
          expect(sum((l) => l.net, t.byRate).equals(t.net), where).toBe(true);
          // The pre-tax (or tax-inclusive) amounts are never changed by rounding.
          const basis = lines.reduce((s, l) => s.add(l.unitPrice.mul(l.quantity).sub(l.discount ?? Money.zero(currency))), Money.zero(currency));
          expect((pricesIncludeTax ? t.gross : t.net).equals(basis), where).toBe(true);
          if (mode === 'perTotal') {
            for (const r of t.byRate) expect(r.tax.equals(pricesIncludeTax ? extractTax(r.gross, r.rate).tax : addTax(r.net, r.rate).tax), where).toBe(true);
          }
        }
      }
      // Conversion: converted lines always add up to the converted total.
      const target = rng.pick(currencies.filter((c) => c !== currency));
      const rate = { from: currency, to: target, rate: `${rng.int(0, 300)}.${String(rng.int(0, 99999)).padStart(5, '0')}` };
      const amounts = rng.array(1, 10, () => Money.fromMinor(rng.int(-50_000, 500_000), currency));
      const conv = convertAll(amounts, rate);
      expect(conv.amounts.reduce((s, a) => s.add(a), Money.zero(target)).equals(conv.total), `seed ${FUZZ_SEED} run ${run} convert`).toBe(true);
      expect(conv.total.equals(convert(amounts.reduce((s, a) => s.add(a), Money.zero(currency)), rate))).toBe(true);
    }
  });
});
