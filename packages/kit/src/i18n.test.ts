import { describe, expect, it } from 'vitest';
import { createI18n, defineMessages, type Translation } from './i18n';
import { Money } from './money';

const en = defineMessages({
  'cart.title': 'Your cart',
  'cart.items': { zero: 'Your cart is empty', one: '{count} item', other: '{count} items' },
  'greeting': 'Hello, {name}!',
  'order.total': 'Total for {name}: {total}',
});
const fr: Translation<typeof en> = {
  'cart.title': 'Votre panier',
  'cart.items': { zero: 'Votre panier est vide', one: '{count} article', other: '{count} articles' },
  'greeting': 'Bonjour, {name} !',
  'order.total': 'Total pour {name} : {total}',
};
const pl: Translation<typeof en> = {
  'cart.title': 'Twój koszyk',
  'cart.items': { zero: 'Koszyk jest pusty', one: '{count} produkt', few: '{count} produkty', many: '{count} produktów', other: '{count} produktu' },
  'greeting': 'Cześć, {name}!',
  'order.total': 'Suma dla {name}: {total}',
};
const de: Translation<typeof en> = {
  'cart.title': 'Ihr Warenkorb',
  'cart.items': { one: '{count} Artikel', other: '{count} Artikel' },
  'greeting': 'Hallo, {name}!',
  'order.total': 'Summe für {name}: {total}',
};

const i18n = createI18n(en, { source: 'en', messages: { en, fr, de, pl } });
// Normalise Intl's narrow/no-break spaces so the expectations stay readable.
const sp = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('i18n for apps (ROADMAP-2 goal 175)', () => {
  it('translates typed keys with placeholders in every locale', () => {
    expect(i18n.translator('en')('greeting', { name: 'Ada' })).toBe('Hello, Ada!');
    expect(i18n.translator('fr')('greeting', { name: 'Ada' })).toBe('Bonjour, Ada !');
    expect(i18n.translator('de')('cart.title')).toBe('Ihr Warenkorb');
  });

  it('plurals follow each locale\'s rules (en, fr, pl) with an exact zero form', () => {
    const items = (l: string, count: number) => sp(i18n.translator(l)('cart.items', { count }));
    expect([0, 1, 2, 1000].map((n) => items('en', n))).toEqual(['Your cart is empty', '1 item', '2 items', '1,000 items']);
    // French: 0 and 1 are "one" (zero form wins for 0), 1.5 too.
    expect([0, 1, 1.5, 2].map((n) => items('fr', n))).toEqual(['Votre panier est vide', '1 article', '1,5 article', '2 articles']);
    // Polish: one, few (2–4, 22–24), many (5–21, 25…), other (fractions).
    expect([1, 3, 5, 22, 25, 1.5].map((n) => items('pl', n))).toEqual(['1 produkt', '3 produkty', '5 produktów', '22 produkty', '25 produktów', '1,5 produktu']);
    expect(items('de', 0)).toBe('0 Artikel');
  });

  it('formats numbers, dates and Money per locale (three locales)', () => {
    const date = Date.UTC(2026, 11, 12, 15, 30);
    const total = Money.of('1234567.89', 'EUR');
    const cases = {
      en: { number: '1,234,567.891', date: 'Dec 12, 2026', money: '€1,234,567.89', jpy: '¥1,235', percent: '19%' },
      fr: { number: '1 234 567,891', date: '12 déc. 2026', money: '1 234 567,89 €', jpy: '1 235 JPY', percent: '19 %' },
      de: { number: '1.234.567,891', date: '12.12.2026', money: '1.234.567,89 €', jpy: '1.235 ¥', percent: '19 %' },
    };
    for (const [locale, want] of Object.entries(cases)) {
      const t = i18n.translator(locale);
      expect(sp(t.number(1234567.891)), locale).toBe(want.number);
      expect(sp(t.date(date)), locale).toBe(want.date);
      expect(sp(t.money(total)), locale).toBe(want.money);
      expect(sp(t.money(Money.of('1235', 'JPY'), locale === 'fr' ? { display: 'code' } : undefined)), locale).toBe(want.jpy);
      expect(sp(t.percent(0.19)), locale).toBe(want.percent);
      expect(sp(t('order.total', { name: 'Ada', total: t.money(total) })), locale).toContain(want.money);
    }
    // Money formatting is exact even past float precision.
    expect(i18n.translator('en').money(Money.of('90071992547409.93', 'USD'))).toBe('$90,071,992,547,409.93');
    expect(i18n.translator('en').date(date, { timeStyle: 'short' })).toBe('3:30 PM');
    expect(i18n.translator('fr').relative(-1, 'day')).toBe('hier');
    expect(i18n.translator('de').list(['A', 'B', 'C'])).toBe('A, B und C');
  });

  it('negotiates locales from Accept-Language and falls back', () => {
    expect(i18n.negotiate('fr-CA,fr;q=0.9,en;q=0.8')).toBe('fr');
    expect(i18n.negotiate('es-ES,de;q=0.5,en;q=0.4')).toBe('de');
    expect(i18n.negotiate('ja, *;q=0.1')).toBe('en');
    expect(i18n.negotiate(null)).toBe('en');
    expect(i18n.negotiate('en-GB;q=0, pl')).toBe('pl');
    expect(i18n.translator('pt-BR').locale).toBe('en');
    expect(i18n.translator('DE-at').locale).toBe('de');
  });

  it('refuses missing keys, wrong shapes and missing parameters at run time', () => {
    const t = i18n.translator('en') as unknown as (k: string, p?: Record<string, unknown>) => string;
    expect(() => t('nope')).toThrow(/unknown message key/);
    expect(() => t('greeting')).toThrow(/missing parameter "name"/);
    expect(() => t('cart.items', {})).toThrow(/numeric "count"/);
    expect(() => createI18n(en, { source: 'en', messages: { en, fr: { ...fr, greeting: undefined } as never } })).toThrow(/"fr" is missing messages: greeting/);
    expect(() => createI18n(en, { source: 'en', messages: { en, fr: { ...fr, greeting: { other: 'x' } } as never } })).toThrow(/must be a string/);
    expect(() => createI18n(en, { source: 'en', messages: { en, fr: { ...fr, 'cart.items': { one: 'x' } } as never } })).toThrow(/needs an "other" form/);
    expect(() => createI18n(en, { source: 'en', messages: { en, 'not a locale': en } as never })).toThrow(/invalid locale/);
  });
});
