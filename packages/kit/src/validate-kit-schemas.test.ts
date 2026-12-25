import { describe, expect, it } from 'vitest';
import { defineApiRoute } from 'pledgestack-api';
import { InputValidationError, markFormValues, safeValidate, untrusted, validate, withRawSearch, type PledgeRequest } from 'pledgestack-shared';
import { defineSchema, f } from './schema';
import { defineSearchParams, sp } from './search-params';

const Cart = defineSchema('cart', { quantity: f.int({ min: 1 }) });
const Search = defineSearchParams({ page: sp.int({ min: 1 }).default(1), tag: sp.array(sp.string()) });

describe('validate() with the schemas of pledgestack/kit', () => {
  it('refuses input a kit schema refuses, and gives the checked value otherwise', () => {
    expect(() => validate(Cart, untrusted({ quantity: { $gt: 0 } }))).toThrow(InputValidationError);
    expect(() => validate(f.int({ min: 1 }), untrusted(0))).toThrow(InputValidationError);
    expect(() => validate(Search, untrusted({ page: 'x' }))).toThrow(InputValidationError);
    const { quantity } = validate(Cart, untrusted({ quantity: 2, extra: 1 }));
    expect(quantity satisfies number).toBe(2);
    expect(validate(f.int(), untrusted(3)) satisfies number).toBe(3);
    expect(validate(Search, untrusted({})).page satisfies number).toBe(1);
  });

  it('names the field in the issues', () => {
    const r = safeValidate(Cart, untrusted({}));
    expect(!r.ok && r.error.issues).toHaveProperty('quantity');
  });

  it('reads numbers from text input, and only there', () => {
    expect(validate(Cart, untrusted({ quantity: '2' }, 'text'))).toEqual({ quantity: 2 });
    expect(validate(Cart, untrusted(markFormValues({ quantity: '2' })))).toEqual({ quantity: 2 });
    const form = new FormData();
    form.set('quantity', '2');
    expect(validate(Cart, untrusted(form))).toEqual({ quantity: 2 });
    expect(safeValidate(Cart, untrusted({ quantity: '2' })).ok).toBe(false);
  });

  it('takes a field left empty in a search form for one that was not sent', () => {
    expect(validate(Search, untrusted({ page: '' })).page).toBe(1);
  });

  it('keeps repeated search params', () => {
    expect(validate(Search, untrusted(withRawSearch({ tag: 'b' }, '?tag=a&tag=b'))).tag).toEqual(['a', 'b']);
  });

  it('defineApiRoute answers 400 to a body its kit schema refuses', async () => {
    let ran = 0;
    const route = defineApiRoute((_req, input) => { ran++; return { status: 200, headers: {}, body: String(input.body.quantity satisfies number) }; }, { validate: { body: Cart } });
    const req = (body: unknown) => ({ url: new URL('http://x/'), method: 'POST', headers: {}, params: {}, query: {}, cookies: {}, body }) as PledgeRequest;
    expect((await route(req({ quantity: 'nope' }))).status).toBe(400);
    expect(ran).toBe(0);
    expect((await route(req({ quantity: 2 }))).body).toBe('2');
  });
});
