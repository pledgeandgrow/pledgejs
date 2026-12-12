import { describe, it, expect } from 'vitest';
import { route } from './route-href';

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
