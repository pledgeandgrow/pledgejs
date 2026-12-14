/** Nested and array fields (ROADMAP-2 goal 133): typed values and typed error paths. */
import { defineSchema, f, type InferInput, type TypedErrors, type Money } from '@pledgestack/kit';

export const Invoice = defineSchema('invoices', {
  id: f.id(),
  customer: f.string(),
  address: f.object({ city: f.string(), note: f.string().optional() }),
  items: f.array(f.object({ sku: f.string(), quantity: f.int(), price: f.money('EUR') })),
});

declare const input: InferInput<typeof Invoice>;
export const qty: number = input.items[0].quantity;
export const price: Money = input.items[0].price;
export const note: string | undefined = input.address.note;
// @ts-expect-error -- items are objects with a numeric quantity
export const wrong: string = input.items[0].quantity;

const errors: TypedErrors<typeof Invoice> = {};
export const e1 = errors['items.3.quantity'];
export const e2 = errors['address.city'];
export const e3 = errors.items;
export const e4 = errors._;
// @ts-expect-error -- no such nested field
export const bad1 = errors['items.0.qty'];
// @ts-expect-error -- address has no zip
export const bad2 = errors['address.zip'];
// @ts-expect-error -- the generated id is not an input
export const bad3 = errors.id;
