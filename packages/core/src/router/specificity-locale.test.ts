import { describe, expect, it } from 'vitest';
import type { I18nConfig, ResolvedRoute } from 'pledgestack-shared';
import { matchRoute } from './match';
import { detectLocale } from './i18n';

const r = (pattern: string) => ({ pattern, filePath: `${pattern}.tsx`, mode: 'ssr' }) as ResolvedRoute;

/** 2026-12-17 audit #48: specificity was a sum, so /:a/:b/:c beat /shop/*path. */
describe('route specificity is compared segment by segment', () => {
  it('a static first segment beats three dynamic segments', () => {
    expect(matchRoute('/shop/a/b', [r('/:a/:b/:c'), r('/shop/*path')])?.route.pattern).toBe('/shop/*path');
    expect(matchRoute('/shop/a/b', [r('/shop/*path'), r('/:a/:b/:c')])?.route.pattern).toBe('/shop/*path');
  });

  it('keeps static > dynamic > catch-all at the same position', () => {
    const routes = [r('/blog/*rest'), r('/blog/:slug'), r('/blog/new')];
    expect(matchRoute('/blog/new', routes)?.route.pattern).toBe('/blog/new');
    expect(matchRoute('/blog/x', routes)?.route.pattern).toBe('/blog/:slug');
    expect(matchRoute('/blog/x/y', routes)?.route.pattern).toBe('/blog/*rest');
  });

  it('an exact page beats an optional catch-all on its own path', () => {
    expect(matchRoute('/docs', [r('/docs/*rest'), r('/docs')])?.route.pattern).toBe('/docs');
  });
});

/** 2026-12-17 audit #49: pt-BR was reduced to pt, and q=0 was ignored. */
describe('detectLocale', () => {
  const config = { locales: ['en', 'pt', 'pt-BR', 'fr'], defaultLocale: 'en' } as I18nConfig;

  it('prefers the exact region locale, then the language', () => {
    expect(detectLocale('pt-br,en;q=0.5', config)).toBe('pt-BR');
    expect(detectLocale('pt-PT', config)).toBe('pt');
  });

  it('honours q-values and drops q=0', () => {
    expect(detectLocale('fr;q=0,pt-BR;q=0.4', config)).toBe('pt-BR');
    expect(detectLocale('en;q=0.2, fr;q=0.9', config)).toBe('fr');
    expect(detectLocale('fr;q=0', config)).toBe('en');
  });
});
