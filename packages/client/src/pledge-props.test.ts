/**
 * SECURITY-100 §A #4 — `data-pledge-props` must be HTML-ATTRIBUTE escaped,
 * not just JSON-escaped. Server-rendered via React `createElement`, the
 * attribute value is entity-encoded (`&quot;`, `&lt;`...) so a hostile prop
 * like `"><script>` cannot terminate the attribute or the tag — and the
 * decoded value still round-trips through `JSON.parse` at hydration.
 *
 * Runs in the default node environment so `pledge()` takes its SSR branch
 * (`typeof window === 'undefined'`).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyScriptSecurity, installRequestScope } from 'pledgestack-shared';
import { pledge } from './pledge';
import { DehydrateState, prefetchQuery } from './advanced-hooks';

const HOSTILE_PROPS = {
  breakout: '"><script>alert(1)</script>',
  quotes: '" autofocus onfocus="alert(1)',
  mixed: "a&b<c>d'e\"f",
};

function decodeAttrEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

describe('data-pledge-props attribute escaping (SSR)', () => {
  it('hostile prop values cannot break out of the attribute', () => {
    const Wrapped = pledge(() => null, { strategy: 'load', name: 'X' });
    const html = renderToStaticMarkup(createElement(Wrapped, HOSTILE_PROPS));

    // No live markup from the prop values anywhere in the wrapper.
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('"><script>');

    // The attribute itself is present and entity-escaped — `"><` is `&quot;&gt;&lt;` inside it.
    const m = /data-pledge-props="([^"]*)"/.exec(html);
    expect(m, 'data-pledge-props attribute present').toBeTruthy();
    const decoded = decodeAttrEntities(m![1]);
    expect(JSON.parse(decoded)).toEqual(HOSTILE_PROPS);
  });

  it('strategy "only" placeholder escapes the same way', () => {
    const Wrapped = pledge(() => null, { strategy: 'only', name: 'Y' });
    const html = renderToStaticMarkup(createElement(Wrapped, HOSTILE_PROPS));
    expect(html).not.toContain('<script>alert');
    const m = /data-pledge-props="([^"]*)"/.exec(html);
    expect(JSON.parse(decodeAttrEntities(m![1]))).toEqual(HOSTILE_PROPS);
  });
});

describe('DehydrateState', () => {
  // prefetchQuery stores into the current request's scope on the server;
  // each test runs as one request with fresh slots.
  beforeEach(() => {
    const slots = new Map<string, unknown>();
    installRequestScope(<T,>(key: string, init: () => T): T => {
      if (!slots.has(key)) slots.set(key, init());
      return slots.get(key) as T;
    });
  });

  it('emits a string literal that cannot close its <script> tag', async () => {
    const hostile = '</script><script>alert(1)</script>';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ v: hostile }))));
    await prefetchQuery(`/api/${hostile}`);
    vi.unstubAllGlobals();

    const html = renderToStaticMarkup(createElement(DehydrateState));
    const body = html.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
    expect(body).not.toContain('</script');
    expect(body).not.toContain('<!--');

    // The emitted assignment is a JS string literal; decoding it twice
    // (literal → JSON → entries) reproduces the hostile key/value exactly.
    const lit = /= ("(?:[^"\\]|\\.)*");/.exec(body)![1];
    const entries = JSON.parse(JSON.parse(lit)) as Record<string, { data: { v: string } }>;
    expect(Object.keys(entries)).toContain(`/api/${hostile}`);
    expect(entries[`/api/${hostile}`].data.v).toBe(hostile);
  });

  it('still qualifies for CSP nonce stamping (pure-JSON bootstrap assignment)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: 1 }))));
    await prefetchQuery('/api/nonce-check');
    vi.unstubAllGlobals();

    const html = renderToStaticMarkup(createElement(DehydrateState));
    expect(applyScriptSecurity(html, { cspNonce: 'N0NCE' })).toContain('nonce="N0NCE"');
  });
});
