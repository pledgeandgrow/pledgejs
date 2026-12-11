/**
 * SECURITY-100 §A #5/#7 — shared `</script>`-breakout corpus.
 *
 * Every value that the framework embeds inside an inline <script> body or an
 * `application/json` script tag must survive this hostile corpus: the emitted
 * HTML must never contain a literal `<` that could terminate the tag early or
 * open a `<!--` comment escape. `escapeJsonForScript`/`scriptSafeStringLiteral`
 * rewrite `<` as `<`, which JSON.parse/JS string decoding reverses exactly.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { escapeJsonForScript, scriptSafeStringLiteral, applyScriptSecurity } from 'pledgestack-shared';
import { manualFlightSerialize } from './rust-rsc';
import { createMetadataInjectorScript } from './streaming-metadata';
import { transformHtml } from './rust-html-transformer';
import { renderHtmlShell } from './rust-html';
import { generateHydrationScript, generateInlineHydrationScript } from './rust-hydration';
import { renderOgImage } from './og-image';

const HOSTILE = [
  '</script><script>alert(1)</script>',
  '<!--<script>alert(1)</script>-->',
  '" autofocus onfocus="alert(1)',
  "';alert('x')//",
  'a&b"c\'d<e>f',
] as const;

const mockRoute = { filePath: '/', segments: [''], pattern: '/' } as never;
const mockManifest = { pledges: [] } as never;

function scriptBody(html: string, id: string): string {
  const m = new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)</script>`).exec(html);
  expect(m, `script #${id} present`).toBeTruthy();
  return m![1];
}

describe('scriptSafeStringLiteral embed corpus', () => {
  it('flight payloads embedded via .push(<literal>) cannot break out', () => {
    for (const h of HOSTILE) {
      const inner = `(self.__pledge_rsc_chunks__=self.__pledge_rsc_chunks__||[]).push(${scriptSafeStringLiteral(h)});`;
      expect(inner).not.toContain('<');
      // The pushed literal evaluates back to the hostile string itself.
      const lit = new RegExp('push\\(("(?:[^"\\\\]|\\\\.)*")\\)').exec(inner)![1];
      expect(JSON.parse(lit)).toBe(h);
    }
  });
});

describe('manualFlightSerialize (rust-rsc JS fallback)', () => {
  it('hostile props/text serialize to JSON that stays inside <script> when escaped at embed', () => {
    for (const h of HOSTILE) {
      const el = createElement('div', { title: h, 'data-x': h }, h);
      const flight = manualFlightSerialize(el);
      // The serialized payload is raw JSON — embed sites escape it.
      const embedded = escapeJsonForScript(flight);
      expect(embedded).not.toContain('</script');
      expect(JSON.parse(embedded)).toEqual(JSON.parse(flight));
      // Double-checked: even a literal wrapper can't be terminated.
      const pushed = `(self.__pledge_rsc_chunks__=self.__pledge_rsc_chunks__||[]).push(${scriptSafeStringLiteral(flight)});`;
      expect(pushed).not.toContain('</script');
    }
  });
});

describe('createMetadataInjectorScript (streaming metadata)', () => {
  const base = {
    title: 'ok',
    description: 'ok',
    keywords: ['a'],
    openGraph: { title: 't', description: 'd', url: 'u', type: 'website', images: ['/i.png'] },
    twitter: { card: 'summary', title: 't', description: 'd', images: ['/i.png'] },
    alternates: { canonical: '/c' },
    other: { 'x-tag': 'y' },
  };

  it('emits no literal < inside the script body for hostile metadata', () => {
    for (const h of HOSTILE) {
      const out = createMetadataInjectorScript({
        ...base,
        title: h,
        description: h,
        keywords: [h],
        openGraph: { ...base.openGraph, title: h, description: h, url: h },
        twitter: { ...base.twitter, title: h, description: h },
        alternates: { canonical: h },
        other: { [h]: h },
      });
      const body = out.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
      expect(body, `body for ${JSON.stringify(h)}`).not.toContain('<');
    }
  });

  it('hostile title still round-trips through the emitted literal', () => {
    const h = HOSTILE[0];
    const out = createMetadataInjectorScript({ title: h });
    const lit = new RegExp('textContent = ("(?:[^"\\\\]|\\\\.)*")').exec(out)![1];
    expect(JSON.parse(lit)).toBe(h);
  });

  it('stamps the request CSP nonce on the inline executable script', () => {
    const out = createMetadataInjectorScript({ title: 'x' }, 'N0NCE');
    expect(out.startsWith('<script nonce="N0NCE">')).toBe(true);
  });
});

describe('transformHtml rscBootstrapData', () => {
  it('escapes < in bootstrap JSON so it cannot close the application/json tag', () => {
    const data = JSON.stringify({ chunk: HOSTILE[0], nested: { v: HOSTILE[1] } });
    const html = transformHtml('<html><head></head><body><div></div></body></html>', {
      rscBootstrapData: data,
    });
    const body = scriptBody(html, '__pledge_rsc_data__');
    expect(body).not.toContain('<');
    expect(JSON.parse(body)).toEqual(JSON.parse(data));
  });
});

describe('renderHtmlShell suspenseBoundaryData', () => {
  it('escapes < in boundary JSON at emission', () => {
    const data = JSON.stringify({ 'b-1': HOSTILE[0] });
    const result = renderHtmlShell({
      content: '<p>hi</p>',
      route: mockRoute,
      suspenseBoundaryData: data,
    });
    const body = scriptBody(result.html, '__pledge_suspense_boundaries__');
    expect(body).not.toContain('<');
    expect(JSON.parse(body)).toEqual(JSON.parse(data));
  });
});

describe('rust-hydration generated scripts', () => {
  it('hostile hydrationData cannot terminate the generated module script', () => {
    for (const h of HOSTILE) {
      const r = generateHydrationScript({
        html: '<div id="__pledge_root__"></div>',
        route: mockRoute,
        manifest: mockManifest,
        mode: 'full',
        hydrationData: h,
      });
      expect(r.script).not.toContain('</script');
    }
  });

  it('hostile chunk paths and selectors are JSON-quoted, not raw-interpolated', () => {
    const r = generateHydrationScript({
      html: `<div data-pledge-component="it's" data-pledge-chunk="/x&quot;.js" data-pledge-interactive="w" data-pledge-events="click,ev'il"></div>`,
      route: mockRoute,
      manifest: mockManifest,
      mode: 'minimal',
    });
    expect(r.script).not.toContain("closest('");
    expect(r.script).not.toContain("addEventListener('");
  });

  it('the minifier preserves // and /* */ inside string literals', () => {
    const r = generateHydrationScript({
      html: '<div data-pledge-chunk="https://cdn.example.com/a.js"></div>',
      route: mockRoute,
      manifest: mockManifest,
      mode: 'full',
      minify: true,
    });
    expect(r.script).toContain('https://cdn.example.com/a.js');
  });

  it('stamps the CSP nonce on the inline hydration script when security is provided', () => {
    const tag = generateInlineHydrationScript({
      html: '<div id="__pledge_root__"></div>',
      route: mockRoute,
      manifest: mockManifest,
      security: { cspNonce: 'N0NCE' },
    });
    expect(tag.startsWith('<script type="module" nonce="N0NCE">')).toBe(true);
    // ...and survives the page-level stamping pass unchanged.
    expect(applyScriptSecurity(tag, { cspNonce: 'OTHER' })).toBe(tag);
  });
});

describe('renderOgImage (React renderToString path)', () => {
  it('React attribute/text escaping keeps hostile content inside the SVG envelope', () => {
    const mod = {
      default: (props: { params: Record<string, string> }) =>
        createElement('div', { title: props.params.x }, props.params.x),
    } as never;
    const svg = renderOgImage(mod, { x: HOSTILE[0] });
    expect(svg).not.toContain('<script>alert');
    expect(svg).toContain('&lt;');
  });
});
