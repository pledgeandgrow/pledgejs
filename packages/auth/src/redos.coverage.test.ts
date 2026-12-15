import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  analyzeRegex,
  isSafeRegex,
  safeRegexExec,
  safeReplace,
  safeRegexTest,
  validateWithSafePattern,
  createSafeRegex,
  scanForReDoS,
} from './redos';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Make Date.now() jump forward by `ms` after the first call, simulating a slow regex. */
function simulateSlowRegex(ms: number) {
  let calls = 0;
  const base = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => (calls++ === 0 ? base : base + ms));
}

describe('analyzeRegex', () => {
  it('reports simple patterns as safe and linear', () => {
    const r = analyzeRegex(/^[a-z]+$/);
    expect(r).toEqual({ safe: true, reasons: [], estimatedComplexity: 'linear' });
    expect(isSafeRegex('^abc$')).toBe(true);
  });

  it('flags the classic nested quantifiers as exponential', () => {
    for (const p of ['(a+)+$', '^(\\w+\\s?)*$', '(x{2,})+', '([a-z]*)*']) {
      const r = analyzeRegex(p);
      expect(r.safe, p).toBe(false);
      expect(r.estimatedComplexity, p).toBe('exponential');
    }
    expect(createSafeRegex('(a+)+$')).toBeNull();
    expect(isSafeRegex('^(ab)+$')).toBe(true);
    expect(isSafeRegex('^[a-z]+(-[a-z]+)*$')).toBe(true);
  });

  it('flags a group with two quantifiers as unsafe', () => {
    const r = analyzeRegex('(a+b+)');
    expect(r.safe).toBe(false);
    expect(r.reasons).toContain('Multiple quantifiers in same group');
    expect(isSafeRegex(/(a+b+)/)).toBe(false);
  });

  it('flags alternation with quantifier as exponential', () => {
    const r = analyzeRegex('(a|b|c)+');
    expect(r.safe).toBe(false);
    expect(r.estimatedComplexity).toBe('exponential');
    expect(r.reasons.some((x) => x.includes('Alternation'))).toBe(true);
  });

  it('flags overlapping alternation branches (prefix / suffix overlap)', () => {
    const prefix = analyzeRegex('(ab|abc)');
    expect(prefix.reasons).toContain('Alternation branches may overlap — exponential backtracking risk');
    expect(prefix.estimatedComplexity).toBe('exponential');
    const suffix = analyzeRegex('(xbc|bc)');
    expect(suffix.safe).toBe(false);
    const disjoint = analyzeRegex('(foo|bar)');
    expect(disjoint.safe).toBe(true);
  });

  it('flags .*+ and .*{n}', () => {
    expect(analyzeRegex('.*+').reasons).toContain('.* followed by + — catastrophic backtracking');
    expect(analyzeRegex('x.*{2}').reasons).toContain('.* followed by bounded quantifier');
  });

  it('flags mixed quantifiers in a group and bounded-then-star', () => {
    expect(analyzeRegex('(a+b*)').reasons).toContain('Mixed + and * quantifiers in group');
    expect(analyzeRegex('(a*b*)').reasons).toContain('Nested quantifier with * inside * detected');
    expect(analyzeRegex('(a{2}b*)').reasons).toContain('Bounded quantifier followed by * in group');
    expect(analyzeRegex('(a++)').reasons).toContain('Nested quantifier with ++ detected');
  });

  it('flags deep nesting as polynomial', () => {
    const r = analyzeRegex('((((a))))');
    expect(r.safe).toBe(false);
    expect(r.estimatedComplexity).toBe('polynomial');
    expect(r.reasons[0]).toMatch(/High nesting depth \(4\)/);
  });
});

describe('safeRegexExec / safeRegexTest', () => {
  it('returns the match when fast', () => {
    const m = safeRegexExec(/(\d+)/, 'abc 123');
    expect(m?.[1]).toBe('123');
    expect(safeRegexExec(/z/, 'abc')).toBeNull();
    expect(safeRegexTest(/b/, 'abc')).toBe(true);
    expect(safeRegexTest(/z/, 'abc')).toBe(false);
  });

  it('returns null / false when execution exceeds the timeout', () => {
    simulateSlowRegex(500);
    expect(safeRegexExec(/a/, 'a', 100)).toBeNull();
    simulateSlowRegex(500);
    expect(safeRegexTest(/a/, 'a', 100)).toBe(false);
  });
});

describe('safeReplace', () => {
  it('replaces with a safe pattern (string or RegExp)', () => {
    expect(safeReplace('b', 'X', 'abc')).toBe('aXc');
    expect(safeReplace(/c/g, 'Y', 'cc')).toBe('YY');
  });

  it('returns the input unchanged for an invalid pattern', () => {
    expect(safeReplace('(', 'X', 'abc(')).toBe('abc(');
  });

  it('returns the input unchanged for an unsafe pattern', () => {
    expect(safeReplace('(a|aa)+', 'X', 'aaaa')).toBe('aaaa');
  });

  it('returns the input unchanged when replacement takes too long', () => {
    simulateSlowRegex(1000);
    expect(safeReplace(/a/, 'X', 'abc', 10)).toBe('abc');
  });
});

describe('validateWithSafePattern', () => {
  it('returns false for invalid pattern strings', () => {
    expect(validateWithSafePattern('x', '[')).toBe(false);
  });

  it('rejects unsafe patterns regardless of input', () => {
    expect(validateWithSafePattern('aaa', '(a|aa)+')).toBe(false);
  });

  it('tests safe patterns', () => {
    expect(validateWithSafePattern('abc123', '^[a-z0-9]+$')).toBe(true);
    expect(validateWithSafePattern('abc 123', /^[a-z0-9]+$/)).toBe(false);
  });
});

describe('createSafeRegex', () => {
  it('builds a RegExp with flags for safe patterns', () => {
    const r = createSafeRegex('^abc$', 'i');
    expect(r).toBeInstanceOf(RegExp);
    expect(r!.flags).toBe('i');
    expect(r!.test('ABC')).toBe(true);
  });

  it('returns null for unsafe or syntactically invalid patterns', () => {
    expect(createSafeRegex('(a|aa)+')).toBeNull();
    expect(createSafeRegex('[')).toBeNull();
    expect(createSafeRegex('abc', 'zz')).toBeNull();
  });
});

describe('scanForReDoS', () => {
  it('reports unsafe regex literals with file/line/severity', () => {
    const findings = scanForReDoS([
      {
        path: 'src/a.ts',
        content: [
          'const ok = /^[a-z]+$/;',
          'const bad = /(x|y|z)+/g;',
          'const poly = /((((q))))/;',
        ].join('\n'),
      },
      { path: 'src/b.ts', content: 'nothing here' },
    ]);
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({ file: 'src/a.ts', line: 2, pattern: '/(x|y|z)+/g', severity: 'error' });
    expect(findings[1]).toMatchObject({ file: 'src/a.ts', line: 3, severity: 'warning' });
  });

  it('returns no findings for clean sources', () => {
    expect(scanForReDoS([{ path: 'c.ts', content: 'const r = /abc/;' }])).toEqual([]);
  });
});
