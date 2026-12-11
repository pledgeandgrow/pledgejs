import { describe, expect, it } from 'vitest';
import { defineSearchParams, sp } from './search-params';

const Params = defineSearchParams({
  page: sp.int({ min: 1 }).default(1),
  sort: sp.enum(['name', 'created'] as const).default('created'),
  q: sp.string({ max: 20 }).default(''),
  archived: sp.boolean(),
  from: sp.date(),
  tag: sp.array(sp.enum(['a', 'b', 'c'] as const)),
  status: sp.enum(['open', 'paid'] as const).optional(),
});

describe('defineSearchParams (ROADMAP goal 69)', () => {
  it('parses typed values from a query string, URLSearchParams or record', () => {
    expect(Params.parse('?page=3&sort=name&q=ada&archived=true&from=2026-02-03&tag=a&tag=c&status=paid')).toEqual({
      page: 3, sort: 'name', q: 'ada', archived: true, from: new Date('2026-02-03T00:00:00Z'), tag: ['a', 'c'], status: 'paid',
    });
    expect(Params.parse(new URLSearchParams('page=2')).page).toBe(2);
    expect(Params.parse({ page: '4', tag: ['b'] })).toMatchObject({ page: 4, tag: ['b'] });
  });

  it('falls back to defaults for missing or invalid values instead of throwing', () => {
    expect(Params.parse('page=0&sort=drop%20table&q=' + 'x'.repeat(50) + '&archived=maybe&from=2026-13-99&tag=z&status=lost')).toEqual({
      page: 1, sort: 'created', q: '', archived: false, from: undefined, tag: [], status: undefined,
    });
    expect(Params.parse('page=1e3').page).toBe(1);
    expect(Params.parse('page=-5').page).toBe(1);
    expect(Params.parse('page=2&page=7').page).toBe(7);
  });

  it('serializes canonically, omitting defaults, and round-trips', () => {
    const v = Params.parse('');
    expect(Params.serialize(v)).toBe('');
    const next = Params.merge(v, { page: 2, tag: ['a', 'b'], from: new Date('2026-01-01T00:00:00Z') });
    const qs = Params.serialize(next);
    expect(qs).toBe('page=2&from=2026-01-01&tag=a&tag=b');
    expect(Params.parse(qs)).toEqual(next);
    expect(Params.href('/orders', { page: 1 })).toBe('/orders');
    expect(Params.href('/orders', { q: 'a&b=c' })).toBe('/orders?q=a%26b%3Dc');
  });
});
