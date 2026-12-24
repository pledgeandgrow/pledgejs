/**
 * ROADMAP goal 94: fuzz manifest validation.
 *
 * Invariants:
 * - `validateRouteManifest` never throws or hangs on arbitrary JSON values;
 * - whenever it returns `ok`, every `file` it vetted is a safe relative
 *   path that `resolveContained` keeps inside the output directory;
 * - `resolveContained` returns null or a path inside the base dir — never
 *   one that escapes it — for any string;
 * - `canonicalJson` round-trips through `JSON.parse`.
 *
 * Iterations: FUZZ_RUNS (default 200; CI runs 20000). Replay: FUZZ_SEED.
 */
import { describe, it, expect } from 'vitest';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { canonicalJson, isSafeManifestFile, resolveContained, validateRouteManifest } from './manifest';
import { forAll, nastyString, type Rng } from '../../../test/fuzz';

const BASE = join(tmpdir(), 'pledge-manifest-fuzz', 'dist');

/** A path-like string: mostly plausible relative paths, often hostile. */
function genFile(rng: Rng): unknown {
  return rng.pick<() => unknown>([
    () => rng.array(1, 4, () => rng.string('abcxyz019-_.', 1, 8)).join(rng.pick(['/', '\\'])),
    () => rng.array(1, 5, () => rng.pick(['..', '.', 'a', 'b.js', '', '%2e%2e', '...', 'C:', 'c:x', '\0', 'x\ny'])).join(rng.pick(['/', '\\', '//'])),
    () => rng.pick(['/', '\\', '//server/share/', 'C:\\', 'C:/', '\\\\?\\C:\\', '']) + nastyString(rng, 0, 10),
    () => nastyString(rng, 0, 20),
    () => rng.anyUtf16(0, 20),
    () => rng.pick([null, 0, 1, true, [], {}, ['a'], { file: 'x' }]),
    () => 'a/'.repeat(rng.int(1000, 3000)),
  ])();
}

function genJson(rng: Rng, depth = 0): unknown {
  const r = rng.int(0, depth > 3 ? 4 : 7);
  switch (r) {
    case 0: return null;
    case 1: return rng.bool();
    case 2: return rng.pick([0, -1, 1, 2, 3, 1.5, 2 ** 53, Number.MAX_SAFE_INTEGER]);
    case 3: return nastyString(rng, 0, 10);
    case 4: return genFile(rng);
    case 5: return rng.array(0, 4, () => genJson(rng, depth + 1));
    default: {
      const o: Record<string, unknown> = {};
      for (let i = rng.int(0, 5); i > 0; i--) {
        o[rng.pick(['file', 'path', 'schema_version', 'frontend', 'api', 'signature', '__proto__', 'constructor', nastyString(rng, 1, 6)])] = genJson(rng, depth + 1);
      }
      return o;
    }
  }
}

/** A mostly-plausible manifest so `ok: true` is actually reached. */
function genManifest(rng: Rng): unknown {
  // One hostile path rejects the whole manifest, so some have none: 200 runs must reach `ok` whatever the seed.
  const plain = rng.bool(0.2);
  const file = () => (plain ? `${rng.string('abc', 1, 8)}/${rng.string('xyz019', 1, 8)}.js` : genFile(rng));
  const entries = () => rng.array(0, 4, () => ({ path: '/' + rng.string('abc/', 0, 8), file: file() }));
  const m: Record<string, unknown> = {};
  if (rng.bool(0.9)) m.frontend = entries();
  if (rng.bool(0.9)) m.api = entries();
  if (rng.bool(0.9)) m.backend = entries();
  if (rng.bool(0.3)) m.middleware = entries();
  for (const k of ['server_entry', 'root_layout', 'not_found', 'global_error']) if (rng.bool(0.3)) m[k] = file();
  if (rng.bool(0.1)) m.schema_version = rng.pick([-1, 1, 2, 3, '2', 2.5]);
  return rng.bool(0.1) ? genJson(rng) : m;
}

function vettedFiles(m: unknown): string[] {
  if (typeof m !== 'object' || m === null) return [];
  const rec = m as Record<string, unknown>;
  const out: string[] = [];
  for (const k of ['frontend', 'api', 'backend', 'middleware']) {
    const v = rec[k];
    if (Array.isArray(v)) for (const e of v) if (e && typeof e === 'object' && 'file' in e) out.push((e as { file: string }).file);
  }
  for (const k of ['server_entry', 'root_layout', 'not_found', 'global_error']) {
    const v = rec[k];
    if (v !== undefined && v !== null) out.push(v as string);
  }
  return out;
}

const inside = (p: string) => {
  const base = resolve(BASE);
  return p === base || p.startsWith(base + sep);
};

describe('manifest validation fuzz (ROADMAP goal 94)', () => {
  it('never throws on arbitrary JSON, and an ok manifest only names contained files', () => {
    let oks = 0;
    let rejects = 0;
    forAll(genManifest, (m) => {
      for (const strict of [false, true]) {
        const r = validateRouteManifest(m, { strict });
        expect(r.ok).toBe(r.errors.length === 0);
        if (!r.ok) {
          rejects++;
          continue;
        }
        oks++;
        for (const file of vettedFiles(m)) {
          expect(isSafeManifestFile(file), JSON.stringify(file)).toBe(true);
          const p = resolveContained(BASE, file);
          expect(p, JSON.stringify(file)).not.toBeNull();
          expect(inside(p!)).toBe(true);
        }
      }
    });
    // Both outcomes must be exercised, or the property proves nothing.
    expect(oks).toBeGreaterThan(0);
    expect(rejects).toBeGreaterThan(0);
  });

  it('resolveContained never returns a path outside the base dir', () => {
    forAll(genFile, (file) => {
      const p = resolveContained(BASE, file as string);
      if (p !== null) expect(inside(p), `${JSON.stringify(file)} → ${p}`).toBe(true);
      if (isSafeManifestFile(file)) expect(p).not.toBeNull();
    });
  });

  it('canonicalJson output parses back to an equal value', () => {
    forAll(
      (rng) => genJson(rng),
      (v) => {
        const plain = JSON.parse(JSON.stringify(v ?? null));
        expect(JSON.parse(canonicalJson(plain))).toEqual(plain);
      },
    );
  });
});
