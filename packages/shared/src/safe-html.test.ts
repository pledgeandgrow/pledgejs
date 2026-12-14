import { describe, it, expect } from 'vitest';
import { html, unsafeHtml, isSafeHtml, assertSafeHtml, escapeToSafeHtml } from './safe-html';

/** ROADMAP goal 34 — SafeHtml typed sink (runtime half; the compile-fail half is typetests/safe-types.typetest.ts). */
describe('SafeHtml', () => {
  it('escapes every interpolation', () => {
    const name = '<img src=x onerror=alert(1)>';
    const out = html`<h1 title="${'"a\'b'}">${name}</h1>`;
    expect(isSafeHtml(out)).toBe(true);
    expect(String(out)).toBe('<h1 title="&quot;a&#39;b">&lt;img src=x onerror=alert(1)&gt;</h1>');
  });

  it('composes nested SafeHtml without double-escaping and renders arrays', () => {
    const items = ['a&b', '<c>'];
    const out = html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul>`;
    expect(out.value).toBe('<ul><li>a&amp;b</li><li>&lt;c&gt;</li></ul>');
  });

  it('renders null/undefined/false as nothing and numbers verbatim', () => {
    expect(html`${null}${undefined}${false}${0}${true}`.value).toBe('0true');
  });

  it('unsafeHtml requires a justification', () => {
    expect(unsafeHtml('<b>x</b>', 'static markup').value).toBe('<b>x</b>');
    expect(() => unsafeHtml('<b>x</b>', '  ')).toThrow(/justification/);
  });

  it('a raw string reaching an HTML sink throws at runtime', () => {
    expect(() => assertSafeHtml('<script>alert(1)</script>')).toThrow(TypeError);
    expect(() => assertSafeHtml({ value: '<x>' })).toThrow(TypeError);
    expect(assertSafeHtml(escapeToSafeHtml('<x>'))).toBe('&lt;x&gt;');
  });
});
