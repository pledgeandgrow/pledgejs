/**
 * SECURITY-100 §A #10 — every user-controlled text node and attribute that
 * reaches the generated OG SVG must be XML-escaped (or dropped by the
 * allowlists): text via `esc()`, attrs via `esc()`, inline-SVG tag names
 * allowlisted, `on*`/`*href*` attribute names dropped, `img` src limited to
 * `data:image/*`.
 */
import { describe, it, expect } from 'vitest';
import { esc, layoutTreeToSvg } from './og-layout';

const HOSTILE_TEXT = '</text><script>alert(1)</script>';

function tree(children: unknown[], style?: Record<string, unknown>) {
  return { type: 'div', props: { style: style ?? {}, children } };
}

describe('esc()', () => {
  it('escapes all five XML-sensitive characters', () => {
    expect(esc(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&#39;f');
  });
});

describe('layoutTreeToSvg', () => {
  it('XML-escapes hostile text nodes so they cannot inject elements', () => {
    const svg = layoutTreeToSvg(tree([HOSTILE_TEXT]), 1200, 630);
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;/text&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('hostile style values are rejected/escaped — never emitted raw', () => {
    const svg = layoutTreeToSvg(
      tree(['x'], { color: 'red" onload="alert(1)', fontFamily: 'a<b>' }),
      1200,
      630,
    );
    expect(svg).not.toContain('onload');
    // Hostile color rejected by safeColor -> falls back to the default.
    expect(svg).toContain('fill="#000000"');
    // fontFamily has `<>` stripped by the family sanitizer before escaping.
    expect(svg).toContain('font-family="ab"');
    expect(svg).not.toMatch(/font-family="[^"]*<[^"]*"/);
  });

  it('drops script/foreignObject/use/image tags inside inline <svg>', () => {
    const svg = layoutTreeToSvg(
      tree([{
        type: 'svg',
        props: {
          width: 10,
          height: 10,
          children: [
            { type: 'script', props: { children: ['alert(1)'] } },
            { type: 'foreignObject', props: { children: ['x'] } },
            { type: 'use', props: { href: 'data:,x' } },
            { type: 'rect', props: { width: 4, height: 4 } },
          ],
        },
      }]),
      1200,
      630,
    );
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<foreignObject');
    expect(svg).not.toContain('<use');
    expect(svg).toContain('<rect');
  });

  it('drops on* and *href* attribute names inside inline <svg>', () => {
    const svg = layoutTreeToSvg(
      tree([{
        type: 'svg',
        props: {
          width: 10,
          height: 10,
          children: [
            {
              type: 'rect',
              props: { width: 4, height: 4, onload: 'alert(1)', href: 'javascript:x', 'data-ok': 'v' },
            },
          ],
        },
      }]),
      1200,
      630,
    );
    expect(svg).not.toContain('onload');
    expect(svg).not.toContain('href');
    expect(svg).toContain('data-ok="v"');
  });

  it('refuses non-data: img src (SSRF/file-read guard)', () => {
    const svg = layoutTreeToSvg(
      tree([{ type: 'img', props: { src: 'https://evil.example/x.png' } }]),
      1200,
      630,
    );
    expect(svg).not.toContain('evil.example');
    expect(svg).not.toContain('<image');
  });

  it('accepts data: image src', () => {
    const svg = layoutTreeToSvg(
      tree([{ type: 'img', props: { src: 'data:image/png;base64,AAAA' } }]),
      1200,
      630,
    );
    expect(svg).toContain('data:image/png;base64,AAAA');
  });
});
