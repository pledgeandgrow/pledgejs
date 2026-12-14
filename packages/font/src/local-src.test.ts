/**
 * Local fonts used to point every @font-face at `/_pledge/font?f=…`, a route
 * nothing serves, and ignored the configured `src`. They now use `src`: a
 * public/ path or an https URL, with optional {weight}/{style} placeholders.
 */
import { describe, expect, it } from 'vitest';
import { resolveFont } from './index';

describe('resolveFont with a self-hosted src', () => {
  it('points @font-face and the preload at the configured public/ file', () => {
    const r = resolveFont({ family: 'MyFont', src: '/fonts/myfont.woff2', weights: [400, 700] });
    expect(r.fontFaceCSS).not.toContain('/_pledge/font');
    expect(r.fontFaceCSS.match(/url\('\/fonts\/myfont\.woff2'\) format\('woff2'\)/g)).toHaveLength(2);
    expect(r.preloadLinks).toEqual(['<link rel="preload" href="/fonts/myfont.woff2" as="font" type="font/woff2" crossorigin>']);
  });

  it('fills {weight} and {style} per face', () => {
    const r = resolveFont({ family: 'Lato', src: '/fonts/lato-{weight}-{style}.woff', weights: [400, 700], styles: ['normal', 'italic'] });
    for (const f of ['lato-400-normal', 'lato-400-italic', 'lato-700-normal', 'lato-700-italic']) {
      expect(r.fontFaceCSS).toContain(`url('/fonts/${f}.woff') format('woff')`);
    }
  });

  it('accepts https URLs and omits format() for unknown extensions', () => {
    const r = resolveFont({ family: 'Cdn', src: 'https://cdn.example/font', weights: [400] });
    expect(r.fontFaceCSS).toContain("src: url('https://cdn.example/font');");
  });

  it('refuses relative, protocol-relative, http and markup-breaking sources', () => {
    for (const src of ['./fonts/a.woff2', '//evil.example/a.woff2', 'http://cdn.example/a.woff2', "/fonts/a.woff2');x{", '/fonts/a b.woff2', '/f"><script>.woff2']) {
      expect(() => resolveFont({ family: 'X', src })).toThrow(/pledgestack-font/);
    }
  });
});
