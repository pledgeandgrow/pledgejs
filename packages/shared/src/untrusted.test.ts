import { describe, it, expect } from 'vitest';
import { untrusted, validate, safeValidate, unsafeUnwrap, isUntrusted, requestInput, InputValidationError } from './untrusted';

const zodLike = {
  safeParse(v: unknown) {
    return typeof v === 'object' && v !== null && typeof (v as { id?: unknown }).id === 'string'
      ? { success: true as const, data: v as { id: string } }
      : { success: false as const, error: new Error('id required') };
  },
};
const parseOnly = {
  parse(v: unknown): number {
    const n = Number(v);
    if (!Number.isInteger(n)) throw new Error('not an int');
    return n;
  },
};

/** ROADMAP goal 40 — Untrusted<T> request inputs. */
describe('Untrusted<T>', () => {
  it('boxes values so they cannot be read or serialized directly', () => {
    const u = untrusted({ id: '1' });
    expect(isUntrusted(u)).toBe(true);
    expect((u as unknown as { id?: string }).id).toBeUndefined();
    expect(String(u)).toBe('[Untrusted]');
    expect(JSON.stringify({ u })).toBe('{"u":"[Untrusted]"}');
  });

  it('validate() supports safeParse, parse and predicate schemas', () => {
    expect(validate(zodLike, untrusted({ id: 'a' }))).toEqual({ id: 'a' });
    expect(validate(parseOnly, untrusted('42'))).toBe(42);
    expect(validate((v): v is string => typeof v === 'string', untrusted('x'))).toBe('x');
  });

  it('validate() throws InputValidationError (400) on mismatch', () => {
    expect(() => validate(zodLike, untrusted({ id: 1 }))).toThrow(InputValidationError);
    expect(() => validate(parseOnly, untrusted('x'))).toThrow(InputValidationError);
    const r = safeValidate((v): v is string => typeof v === 'string', untrusted(5));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.status).toBe(400);
  });

  it('requestInput reads the request lazily', () => {
    const req = { params: {} as Record<string, string>, query: { q: 'x' }, headers: {}, cookies: {}, body: undefined };
    const input = requestInput(req);
    req.params = { id: 'late' };
    expect(validate(zodLike, input.params)).toEqual({ id: 'late' });
    expect(unsafeUnwrap(input.query, 'test')).toEqual({ q: 'x' });
    expect(() => unsafeUnwrap(input.query, '')).toThrow(/justification/);
  });
});
