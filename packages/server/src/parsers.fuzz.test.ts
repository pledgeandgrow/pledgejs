/**
 * ROADMAP goal 94: fuzz the server's cookie and header parsers.
 *
 * Invariants:
 * - cookies round-trip: anything `CookieJar.set` serialises, `parseCookies`
 *   reads back unchanged; signed cookies verify only under their own name;
 * - `parseCookies` never throws, never hangs, never pollutes a prototype;
 * - `CookieJar.set` rejects bad names/paths/domains with a plain `Error` and
 *   never emits CR/LF (no response splitting);
 * - `sanitizeHeaderValue` output has no CR/LF/NUL, is idempotent and only
 *   removes characters;
 * - `stripInternalRequestHeaders` leaves no spoofable internal header.
 *
 * Iterations: FUZZ_RUNS (default 200; CI runs 20000). Replay: FUZZ_SEED.
 */
import { describe, it, expect } from 'vitest';
import { parseCookies, sanitizeHeaderValue, stripInternalRequestHeaders } from './handler';
import { CookieJar, signCookieValue, verifyCookieValue } from './server-utils';
import { forAll, nastyString, type Rng } from '../../../test/fuzz';

const TOKEN_CHARS = "!#$%&'*+-.^_`|~0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const tokenName = (rng: Rng) => rng.string(TOKEN_CHARS, 1, 12);

describe('cookie parsing fuzz (ROADMAP goal 94)', () => {
  it('round-trips CookieJar.set → parseCookies for any well-formed value', () => {
    forAll(
      (rng) => {
        const entries = new Map<string, string>();
        for (let i = rng.int(1, 6); i > 0; i--) {
          const name = tokenName(rng);
          if (name === '__proto__') continue;
          entries.set(name, rng.bool(0.5) ? rng.unicode(0, 24) : nastyString(rng, 0, 10));
        }
        return [...entries];
      },
      (entries) => {
        const store: Record<string, string> = {};
        const jar = new CookieJar(store);
        for (const [name, value] of entries) jar.set(name, value);
        // A browser echoes back only the name=value pair of each Set-Cookie.
        const header = Object.values(store).map((c) => c.split(';')[0]).join('; ');
        expect(header).not.toMatch(/[\r\n]/);
        expect(parseCookies({ cookie: header })).toEqual(Object.fromEntries(entries));
      },
    );
  });

  it('parseCookies never throws, never hangs and never pollutes prototypes on hostile headers', () => {
    forAll(
      (rng) => (rng.bool(0.5) ? nastyString(rng, 0, 60) : rng.anyUtf16(0, 200)) + (rng.bool(0.02) ? ';a=b'.repeat(20000) : ''),
      (header) => {
        const out = parseCookies({ cookie: header });
        // PJR-19: a null-prototype record, so no cookie name reaches a prototype.
        expect(Object.getPrototypeOf(out)).toBe(null);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        for (const v of Object.values(out)) expect(typeof v).toBe('string');
        expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(false);
      },
    );
  });

  it('CookieJar.set rejects bad input with a plain Error and never emits CR/LF', () => {
    forAll(
      (rng) => ({
        name: rng.bool(0.6) ? nastyString(rng, 0, 8) : tokenName(rng),
        value: rng.unicode(0, 16),
        path: rng.bool(0.5) ? '/' + nastyString(rng, 0, 6) : undefined,
        domain: rng.bool(0.3) ? nastyString(rng, 1, 6) : undefined,
      }),
      ({ name, value, path, domain }) => {
        const store: Record<string, string> = {};
        try {
          new CookieJar(store).set(name, value, { path, domain });
        } catch (err) {
          expect(err).toBeInstanceOf(Error);
          expect((err as Error).message).toMatch(/^Invalid cookie (name|path|domain)/);
          return;
        }
        // eslint-disable-next-line no-control-regex -- asserting no CTLs reach the header
        for (const line of Object.values(store)) expect(line).not.toMatch(/[\r\n\x00]/);
      },
    );
  });

  it('signed cookies round-trip under their own name and fail under any other', () => {
    forAll(
      (rng) => ({ name: tokenName(rng), other: tokenName(rng), value: rng.unicode(0, 20), tamper: rng.int(0, 3) }),
      ({ name, other, value, tamper }) => {
        const signed = signCookieValue(value, name);
        expect(verifyCookieValue(signed, name)).toBe(value);
        if (other !== name) expect(verifyCookieValue(signed, other)).toBeNull();
        const mutated = tamper === 0 ? signed.slice(0, -1) : tamper === 1 ? `${signed}0` : tamper === 2 ? signed.replace('v2.', 'v1.') : `x${signed}`;
        expect(verifyCookieValue(mutated, name)).toBeNull();
      },
    );
  });
});

describe('header parsing fuzz (ROADMAP goal 94)', () => {
  it('sanitizeHeaderValue strips CR/LF/NUL, is idempotent and only removes characters', () => {
    forAll(
      (rng) => (rng.bool(0.5) ? nastyString(rng, 0, 40) : rng.anyUtf16(0, 80)),
      (value) => {
        const out = sanitizeHeaderValue(value);
        // eslint-disable-next-line no-control-regex -- asserting no CTLs survive
        expect(out).not.toMatch(/[\r\n\x00]/);
        expect(sanitizeHeaderValue(out)).toBe(out);
        // Subsequence check: every output UTF-16 unit appears, in order, in the
        // input. By unit, not by code point: removing a control character
        // between two lone surrogates joins them into a pair the input never had.
        let j = 0;
        for (let i = 0; i < out.length; i++) {
          j = value.indexOf(out.charAt(i), j);
          expect(j).toBeGreaterThanOrEqual(0);
          j += 1;
        }
      },
    );
  });

  it('stripInternalRequestHeaders leaves no spoofable x-pledge-*/x-middleware-* header in any casing', () => {
    const PREFIXES = ['x-pledge-', 'X-Pledge-', 'X-PLEDGE-', 'x-middleware-', 'X-Middleware-', 'x-pledgex', 'x-', ''];
    forAll(
      (rng) => {
        const headers: Record<string, string> = {};
        for (let i = rng.int(0, 10); i > 0; i--) headers[rng.pick(PREFIXES) + rng.string('abcdefghijklmnop-_', 0, 10)] = nastyString(rng, 0, 5);
        if (rng.bool(0.3)) headers[rng.pick(['x-pledge-action-id', 'X-Pledge-Action-Id'])] = 'id';
        return headers;
      },
      (headers) => {
        const before = { ...headers };
        stripInternalRequestHeaders(headers);
        for (const key of Object.keys(headers)) {
          const lower = key.toLowerCase();
          expect(lower.startsWith('x-middleware-')).toBe(false);
          if (lower.startsWith('x-pledge-')) expect(lower).toBe('x-pledge-action-id');
        }
        // Nothing else is touched.
        for (const [k, v] of Object.entries(before)) {
          const lower = k.toLowerCase();
          if (!lower.startsWith('x-pledge-') && !lower.startsWith('x-middleware-')) expect(headers[k]).toBe(v);
        }
      },
    );
  });
});
