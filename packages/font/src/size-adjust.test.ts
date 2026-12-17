import { describe, expect, it } from 'vitest';
import { calculateSizeAdjust, generateOptimizedFontCSS } from './index';

/** 2026-12-17 audit #45: overrides ignored units-per-em (line-gap-override: 6700%) and the wrong metrics were passed. */
describe('calculateSizeAdjust', () => {
  // Inter-like metrics in a 2048-unit em.
  const inter = { ascent: 1984, descent: -494, lineGap: 0, unitsPerEm: 2048, avgCharWidth: 0.55 };

  it('normalises by units-per-em and divides by size-adjust', () => {
    const r = calculateSizeAdjust(inter, 'Arial');
    expect(r.sizeAdjust).toBeCloseTo(110, 5); // 0.55 / 0.5
    expect(r.fontFaceCSS).toContain('size-adjust: 110.00%;');
    expect(r.fontFaceCSS).toContain(`ascent-override: ${((1984 / 2048 / 1.1) * 100).toFixed(2)}%;`);
    expect(r.fontFaceCSS).toContain(`descent-override: ${((494 / 2048 / 1.1) * 100).toFixed(2)}%;`);
    expect(r.fontFaceCSS).toContain('line-gap-override: 0.00%;');
  });

  it('a non-zero line gap stays a sane percentage', () => {
    const r = calculateSizeAdjust({ ascent: 900, descent: 200, lineGap: 67, unitsPerEm: 1000 }, 'Arial');
    expect(r.fontFaceCSS).toContain('line-gap-override: 6.70%;');
    expect(r.sizeAdjust).toBe(100);
  });
});

describe('generateOptimizedFontCSS', () => {
  it('uses the web font metrics (not the fallback metrics) as the target', () => {
    const out = generateOptimizedFontCSS(
      { family: 'Inter', src: '/fonts/inter.woff2', fallback: ['Arial'] },
      { ascent: 1984, descent: 494, lineGap: 0, unitsPerEm: 2048 },
    );
    expect(out.fontFaceCSS).toContain(`ascent-override: ${((1984 / 2048) * 100).toFixed(2)}%;`);
    expect(out.fallbackCSS).toBe("'Arial-fallback'");
  });
});
