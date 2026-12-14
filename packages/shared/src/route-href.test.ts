import { describe, it, expect } from 'vitest';
import { href, RAW_SEARCH, route, routeParamsFor, serializeSearch, withRawSearch } from './route-href';

// ROADMAP-2 goal 125: runtime half of typed links (the type half is
// typetests/route-href.typetest.tsx).
describe('route()', () => {
  it('builds hrefs from a pattern and params, encoding each segment', () => {
    expect(route('/')).toBe('/');
    expect(route('/blog/:slug', { slug: 'hello world' })).toBe('/blog/hello%20world');
    expect(route('/shop/:category/:id', { category: 'shoes', id: '42' }, { sort: 'price', page: 2, x: undefined })).toBe('/shop/shoes/42?sort=price&page=2');
    expect(route('/docs/*path', { path: ['guide', 'install'] })).toBe('/docs/guide/install');
  });

  it('refuses a missing or empty param at run time', () => {
    expect(() => route('/blog/:slug', {} as { slug: string })).toThrow(/missing param "slug"/);
    expect(() => route('/blog/:slug', { slug: '' })).toThrow(/missing param "slug"/);
    expect(() => route('/docs/*path', { path: [] as unknown as string })).toThrow(/missing param "path"/);
  });

  it('encodes a slash inside a param instead of adding a segment', () => {
    expect(route('/blog/:slug', { slug: '../admin' })).toBe('/blog/..%2Fadmin');
  });
});

// Typed routes: href() and the search serialization it shares with route().
describe('href()', () => {
  it('builds a path from params, typed search params and a hash', () => {
    expect(href('/')).toBe('/');
    expect(href('/orders', { search: { page: 2, status: ['open', 'paid'], q: undefined, done: false } })).toBe('/orders?page=2&status=open&status=paid&done=false');
    expect(href('/orders/:id', { params: { id: 'a b' }, search: { tab: 'items' }, hash: '#notes' })).toBe('/orders/a%20b?tab=items#notes');
    expect(href('/docs/*path', { params: { path: ['guide', 'install'] }, hash: 'a b' })).toBe('/docs/guide/install#a%20b');
    expect(href('/orders', { search: {} })).toBe('/orders');
  });

  it('refuses missing params at run time, like route()', () => {
    expect(() => href('/orders/:id', { params: {} as { id: string } })).toThrow(/missing param "id"/);
  });
});

describe('serializeSearch()', () => {
  it('writes values the way defineSearchParams reads them', () => {
    expect(serializeSearch({ from: new Date('2026-03-04T15:00:00Z'), n: 1.5, b: true, tags: ['a&b', 'c'], none: null, skip: undefined })).toBe('from=2026-03-04&n=1.5&b=true&tags=a%26b&tags=c');
    expect(serializeSearch(undefined)).toBe('');
  });

  it('refuses values that would not round-trip', () => {
    expect(() => serializeSearch({ d: new Date('nope') })).toThrow(/invalid Date/);
    expect(() => serializeSearch({ n: Number.NaN })).toThrow(/non-finite/);
    expect(() => serializeSearch({ n: Infinity })).toThrow(/non-finite/);
  });
});

describe('routeParamsFor()', () => {
  it('keeps the pattern\'s params only and splits catch-alls into segments', () => {
    expect(routeParamsFor('/shop/:category/:id', { category: 'shoes', id: '42', extra: 'x' })).toEqual({ category: 'shoes', id: '42' });
    expect(routeParamsFor('/docs/*path', { path: 'a/b/' })).toEqual({ path: ['a', 'b'] });
    expect(routeParamsFor('/docs/*path', { path: ['a', 'b'] })).toEqual({ path: ['a', 'b'] });
    expect(routeParamsFor('/docs/*path', {})).toEqual({ path: [] });
    expect(routeParamsFor('/blog/:slug', { slug: ['x'] })).toEqual({ slug: '' });
    expect(routeParamsFor('/blog/:slug', undefined)).toEqual({ slug: '' });
    expect(routeParamsFor('/', { a: 'b' })).toEqual({});
  });

  it('ignores inherited keys', () => {
    expect(routeParamsFor('/x/:toString', {})).toEqual({ toString: '' });
  });
});

describe('withRawSearch()', () => {
  it('attaches the raw query under a non-enumerable symbol', () => {
    const r = withRawSearch({ a: '1' }, '?a=1&a=2');
    expect((r as Record<symbol, unknown>)[RAW_SEARCH]).toBe('?a=1&a=2');
    expect(Object.keys(r)).toEqual(['a']);
    expect(JSON.stringify(r)).toBe('{"a":"1"}');
    expect({ ...r }).toEqual({ a: '1' });
  });
});
