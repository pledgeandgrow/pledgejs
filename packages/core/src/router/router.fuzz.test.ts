/**
 * ROADMAP goal 94: fuzz the router's path matching.
 *
 * Invariants:
 * - round-trip: a pathname built from a pattern by encoding each param
 *   matches that pattern and decodes back to exactly the params it was
 *   built from;
 * - a dynamic `:param` never captures a raw `/` — a match cannot span
 *   segments it was not declared over;
 * - arbitrary (hostile) pathnames and patterns never throw and never hang.
 *
 * Iterations: FUZZ_RUNS (default 200; CI runs 20000). Replay: FUZZ_SEED.
 */
import { describe, it, expect } from 'vitest';
import type { ResolvedRoute } from 'pledgestack-shared';
import { compilePattern, matchRoute } from './match';
import { forAll, nastyString, type Rng } from '../../../../test/fuzz';

type Seg = { kind: 'static'; text: string } | { kind: 'param'; name: string } | { kind: 'catch'; name: string };

const route = (pattern: string): ResolvedRoute =>
  ({ pattern, filePath: `app${pattern}/page.tsx`, isLayout: false }) as unknown as ResolvedRoute;

/** Static segment text: URL-safe chars plus regex metacharacters the compiler must escape. */
const STATIC_CHARS = 'abcdefxyz0123456789-_.~+()$^|[]{}!';

function genSegments(rng: Rng): Seg[] {
  const n = rng.int(0, 5);
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const r = rng.next();
    if (r < 0.55) segs.push({ kind: 'static', text: rng.string(STATIC_CHARS, 1, 8) });
    else segs.push({ kind: 'param', name: `p${i}` });
  }
  // A catch-all is only meaningful as the last segment.
  if (rng.bool(0.3)) segs.push({ kind: 'catch', name: 'rest' });
  return segs;
}

const toPattern = (segs: Seg[]) =>
  '/' + segs.map((s) => (s.kind === 'static' ? s.text : s.kind === 'param' ? `:${s.name}` : `*${s.name}`)).join('/');

describe('router fuzz (ROADMAP goal 94)', () => {
  // Regressions the fuzzer found.
  it('a root catch-all (`app/[...slug]`) matches every path, not only "/"', () => {
    expect(matchRoute('/a/b', [route('/*slug')])?.params).toEqual({ slug: 'a/b' });
    expect(matchRoute('/', [route('/*slug')])?.params).toEqual({ slug: '' });
  });

  it('a trailing slash does not leak into a catch-all param', () => {
    expect(matchRoute('/docs/a/b/', [route('/docs/*rest')])?.params).toEqual({ rest: 'a/b' });
  });

  it('round-trips encoded params through compilePattern/matchRoute', () => {
    forAll(
      (rng) => {
        const segs = genSegments(rng);
        const values: Record<string, string> = {};
        const parts: string[] = [];
        for (const s of segs) {
          if (s.kind === 'static') parts.push(s.text);
          else if (s.kind === 'param') {
            const v = rng.bool(0.5) ? rng.unicode(1, 10) : nastyString(rng, 1, 6);
            values[s.name] = v;
            parts.push(encodeURIComponent(v));
          } else {
            const rest = rng.array(0, 4, () => (rng.bool(0.5) ? rng.unicode(1, 6) : nastyString(rng, 1, 4)));
            values[s.name] = rest.join('/');
            parts.push(...rest.map(encodeURIComponent));
          }
        }
        let pathname = '/' + parts.join('/');
        if (rng.bool(0.2) && pathname !== '/') pathname += '/';
        return { pattern: toPattern(segs), pathname, values };
      },
      ({ pattern, pathname, values }) => {
        const m = matchRoute(pathname, [route(pattern)]);
        expect(m, `${pathname} should match ${pattern}`).not.toBeNull();
        expect(m!.params).toEqual(values);
      },
    );
  });

  it('a :param never captures a raw "/" and static segments match literally', () => {
    forAll(
      (rng) => ({ segs: genSegments(rng).filter((s) => s.kind !== 'catch'), path: nastyString(rng, 0, 30) }),
      ({ segs, path }) => {
        const pattern = toPattern(segs);
        const pathname = '/' + path.replace(/^\/+/, '');
        const m = matchRoute(pathname, [route(pattern)]);
        if (!m) return;
        const rawSegs = pathname.replace(/\/$/, '').split('/').slice(1);
        expect(rawSegs.length).toBe(segs.length);
        segs.forEach((s, i) => {
          if (s.kind === 'static') expect(rawSegs[i]).toBe(s.text);
          else expect(rawSegs[i]).not.toContain('/');
        });
      },
    );
  });

  it('never throws or hangs on hostile pathnames and patterns', () => {
    const table = [
      route('/'),
      route('/blog/:slug'),
      route('/blog/*rest'),
      route('/docs/:section/:page'),
      route('/shop/(x)/[y]/*all'),
    ];
    forAll(
      (rng) => ({
        pathname: rng.pick(['/', '']) + (rng.bool(0.5) ? nastyString(rng, 0, 40) : rng.anyUtf16(0, 60)) + (rng.bool(0.05) ? '/a'.repeat(5000) : ''),
        pattern: '/' + nastyString(rng, 0, 20),
      }),
      ({ pathname, pattern }) => {
        const m = matchRoute(pathname, [...table, route(pattern)]);
        if (m) {
          expect(m.pathname).toBe(pathname);
          for (const v of Object.values(m.params)) expect(typeof v).toBe('string');
        }
        const { regex } = compilePattern(pattern);
        expect(regex).toBeInstanceOf(RegExp);
      },
    );
  });
});
