import { describe, expect, it } from 'vitest';
import { checkRedirects, compileRedirects, findRedirect, type RedirectRule } from './redirects';

const go = (path: string, ...rules: RedirectRule[]) => findRedirect(path, compileRedirects(rules));

describe('redirects', () => {
  it('fills names and catch-alls, encoded', () => {
    expect(go('/blog/a%20b', { from: '/blog/:slug', to: '/news/:slug' })).toEqual({ to: '/news/a%20b', status: 308 });
    expect(go('/docs/v1/a/b/', { from: '/docs/v1/*rest', to: 'https://old.test/*rest', status: 302 })).toEqual({ to: 'https://old.test/a/b', status: 302 });
    expect(go('/other', { from: '/blog/:slug', to: '/news/:slug' })).toBeNull();
    // A value never becomes a host.
    expect(go('/x//evil.test', { from: '/x/*rest', to: '/*rest' })?.to).toBe('/evil.test');
    expect(go('/x/%2F%2Fevil.test', { from: '/x/:a', to: '/:a' })?.to).toBe('/%2F%2Fevil.test');
  });

  it('a chain is one step for the visitor, temporary when one of its steps is', () => {
    const rules: RedirectRule[] = [{ from: '/a', to: '/b' }, { from: '/b', to: '/c', status: 307 }, { from: '/c', to: '/d' }];
    expect(go('/a', ...rules)).toEqual({ to: '/d', status: 307 });
    expect(checkRedirects(rules)).toEqual([]);
  });

  it('loops, unknown names and bad targets are refused with the rule named', () => {
    expect(checkRedirects([{ from: '/a', to: '/b' }, { from: '/b', to: '/a' }])).toEqual([
      'config.redirects: /a leads back to itself (through /b)',
      'config.redirects: /b leads back to itself (through /a)',
    ]);
    expect(checkRedirects([{ from: '/blog/*rest', to: '/blog/new/*rest' }])[0]).toContain('leads back to itself');
    expect(checkRedirects([{ from: '/a', to: '/:slug' }])).toEqual(['config.redirects[0].to uses "slug", which /a does not have']);
    expect(checkRedirects([{ from: '/a', to: '//evil.test' }])[0]).toContain('must be a path or an http(s) address');
    expect(checkRedirects([{ from: '/a', to: '/b', status: 200 }])[0]).toContain('status');
    expect(checkRedirects([{ from: '/a', to: '/b' }, { from: '/a', to: '/c' }])).toEqual(['config.redirects has two rules for /a']);
  });
});
