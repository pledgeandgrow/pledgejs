/**
 * Tiny seeded property/fuzz harness (ROADMAP goal 94) — no dependency.
 *
 * - `FUZZ_RUNS` sets the iteration count (default 200 for `pnpm test`; CI's
 *   fuzz step raises it to 20000).
 * - `FUZZ_SEED` replays a run. Every failure message names the seed and the
 *   iteration, so a CI failure reproduces locally with
 *   `FUZZ_SEED=<seed> npx vitest run <file>`.
 *
 * Lives outside `packages/` so it is neither compiled into a package nor
 * counted in coverage.
 */

export const FUZZ_RUNS = Math.max(1, Number(process.env.FUZZ_RUNS) || 200);
export const FUZZ_SEED = Number(process.env.FUZZ_SEED) || (Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0;

/** Per-call time bound: anything slower is treated as a hang (ReDoS, runaway loop). */
export const CALL_BUDGET_MS = Number(process.env.FUZZ_CALL_BUDGET_MS) || 250;

/** mulberry32 — small, fast, good enough for test-input generation. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** Integer in [min, max]. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  bool(p = 0.5): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
  array<T>(min: number, max: number, gen: () => T): T[] {
    return Array.from({ length: this.int(min, max) }, gen);
  }
  /** String of `min..max` chars drawn from `alphabet` (a string or code-point list). */
  string(alphabet: string | readonly string[], min = 0, max = 16): string {
    const chars = typeof alphabet === 'string' ? Array.from(alphabet) : alphabet;
    let out = '';
    const n = this.int(min, max);
    for (let i = 0; i < n; i++) out += this.pick(chars);
    return out;
  }
  /** Well-formed Unicode (no lone surrogates): ASCII, controls, Latin-1, BMP and astral. */
  unicode(min = 0, max = 16): string {
    let out = '';
    const n = this.int(min, max);
    for (let i = 0; i < n; i++) {
      const bucket = this.int(0, 9);
      let cp: number;
      if (bucket < 5) cp = this.int(0x20, 0x7e);
      else if (bucket === 5) cp = this.int(0x00, 0x1f);
      else if (bucket === 6) cp = this.int(0x80, 0xff);
      else if (bucket === 7) cp = this.int(0x100, 0xd7ff);
      else if (bucket === 8) cp = this.int(0xe000, 0xfffd);
      else cp = this.int(0x10000, 0x10ffff);
      out += String.fromCodePoint(cp);
    }
    return out;
  }
  /** Raw UTF-16 including lone surrogates — for "must not crash" properties. */
  anyUtf16(min = 0, max = 16): string {
    let out = '';
    const n = this.int(min, max);
    for (let i = 0; i < n; i++) out += String.fromCharCode(this.int(0, 0xffff));
    return out;
  }
}

/** Characters that tend to break parsers, separators and path handling. */
export const NASTY = [
  '/', '\\', '.', '..', '%', '%2e', '%2f', '%5c', '%00', '%ZZ', '%', ';', '=', ',', ' ', '\t',
  '\r', '\n', '\0', '"', "'", '<', '>', '?', '#', '&', '*', ':', '[', ']', '(', ')', '{', '}',
  '|', '^', '$', '+', '~', '@', '!', ' ', '‮', '﻿', '\u{1f600}',
] as const;

/** A string mixing ordinary ASCII with NASTY tokens. */
export function nastyString(rng: Rng, min = 0, max = 12): string {
  let out = '';
  const n = rng.int(min, max);
  for (let i = 0; i < n; i++) out += rng.bool(0.4) ? rng.pick(NASTY) : rng.string('abcxyzABC019-_', 1, 3);
  return out;
}

/**
 * Runs `property` `runs` times with inputs from `gen`. A throw (or a call
 * exceeding CALL_BUDGET_MS) fails with the seed, iteration and input.
 */
export function forAll<T>(
  gen: (rng: Rng) => T,
  property: (input: T, rng: Rng) => void,
  opts: { runs?: number; seed?: number } = {},
): void {
  const runs = opts.runs ?? FUZZ_RUNS;
  const seed = opts.seed ?? FUZZ_SEED;
  const rng = new Rng(seed);
  for (let i = 0; i < runs; i++) {
    const input = gen(rng);
    const t0 = performance.now();
    try {
      property(input, rng);
    } catch (err) {
      throw new Error(
        `property failed (FUZZ_SEED=${seed}, iteration ${i}) for input ${describe(input)}:\n${err instanceof Error ? err.stack ?? err.message : String(err)}`,
      );
    }
    const ms = performance.now() - t0;
    if (ms > CALL_BUDGET_MS) {
      throw new Error(`property took ${ms.toFixed(1)}ms > ${CALL_BUDGET_MS}ms (FUZZ_SEED=${seed}, iteration ${i}) for input ${describe(input)}`);
    }
  }
}

/** Async variant of {@link forAll}. */
export async function forAllAsync<T>(
  gen: (rng: Rng) => T,
  property: (input: T, rng: Rng) => Promise<void>,
  opts: { runs?: number; seed?: number; budgetMs?: number } = {},
): Promise<void> {
  const runs = opts.runs ?? FUZZ_RUNS;
  const seed = opts.seed ?? FUZZ_SEED;
  const budget = opts.budgetMs ?? CALL_BUDGET_MS * 8;
  const rng = new Rng(seed);
  for (let i = 0; i < runs; i++) {
    const input = gen(rng);
    const t0 = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        property(input, rng),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error(`hung for more than ${budget}ms`)), budget);
        }),
      ]);
    } catch (err) {
      throw new Error(
        `property failed (FUZZ_SEED=${seed}, iteration ${i}) after ${(performance.now() - t0).toFixed(1)}ms for input ${describe(input)}:\n${err instanceof Error ? err.stack ?? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function describe(v: unknown): string {
  try {
    const s = JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x));
    return s === undefined ? String(v) : s.length > 2000 ? `${s.slice(0, 2000)}…` : s;
  } catch {
    return String(v);
  }
}
