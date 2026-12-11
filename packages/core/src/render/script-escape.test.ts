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
import { createMetadataInjectorScript } from './streaming-metadata';
import { renderOgImage } from './og-image';

const HOSTILE = [
  '</script><script>alert(1)</script>',
  '<!--<script>alert(1)</script>-->',
  '" autofocus onfocus="alert(1)',
  "';alert('x')//",
  'a&b"c\'d<e>f',
] as const;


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
