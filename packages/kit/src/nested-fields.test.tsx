// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { Money } from './money';
import { errorAt, fieldName, useFieldArray } from './react';
import { defineSchema, f, unflattenForm, type TypedErrors } from './schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** ROADMAP-2 goal 133: nested and array fields (line items, addresses) with typed errors. */
const Invoice = defineSchema('invoices', {
  id: f.id(),
  customer: f.string({ min: 2 }),
  address: f.object({
    street: f.string(),
    city: f.string({ min: 2 }),
    zip: f.string({ pattern: /^\d{5}$/ }),
    note: f.string().optional(),
  }),
  items: f.array(f.object({
    sku: f.string({ pattern: /^[A-Z]{3}-\d+$/ }),
    quantity: f.int({ min: 1, max: 99 }),
    price: f.money('EUR'),
  }), { min: 1, max: 20 }),
  tags: f.array(f.enum(['urgent', 'export'] as const)).optional(),
});

function post(fields: Array<[string, string]>): FormData {
  const fd = new FormData();
  for (const [k, v] of fields) fd.append(k, v);
  return fd;
}

describe('nested and array fields (goal 133)', () => {
  it('parses a posted form with an address and line items into typed values', () => {
    const r = Invoice.parseForm(post([
      ['customer', 'Acme'],
      ['address.street', '1 Main St'], ['address.city', 'Paris'], ['address.zip', '75001'],
      ['items.0.sku', 'ABC-1'], ['items.0.quantity', '2'], ['items.0.price', '9.90'],
      ['items[1][sku]', 'XYZ-22'], ['items[1][quantity]', '1'], ['items[1][price]', '100'],
      ['tags.0', 'urgent'],
    ]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.address).toEqual({ street: '1 Main St', city: 'Paris', zip: '75001' });
    expect(r.value.items).toHaveLength(2);
    expect(r.value.items[0].quantity).toBe(2);
    expect(r.value.items[1].price).toBeInstanceOf(Money);
    expect(r.value.items[1].price.toDecimal()).toBe('100.00');
    expect(r.value.tags).toEqual(['urgent']);
  });

  it('reports errors per nested path, and the list count on the array', () => {
    const r = Invoice.parseForm(post([
      ['customer', 'Acme'],
      ['address.street', '1 Main St'], ['address.city', 'P'], ['address.zip', 'abc'],
      ['items.0.sku', 'ABC-1'], ['items.0.quantity', '0'], ['items.0.price', '9.999'],
      ['items.1.sku', 'nope'], ['items.1.quantity', 'two'], ['items.1.price', '1'],
    ]));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const errors: TypedErrors<typeof Invoice> = r.errors;
    expect(errors).toEqual({
      'address.city': 'Must be at least 2 characters',
      'address.zip': 'Invalid format',
      'items.0.quantity': 'Must be at least 1',
      'items.0.price': expect.stringMatching(/decimal|digits|precision/i),
      'items.1.sku': 'Invalid format',
      'items.1.quantity': 'Expected a number',
    });
    expect(errorAt(r.errors, 'items', 1, 'sku')).toBe('Invalid format');
    const empty = Invoice.parseForm(post([['customer', 'Acme'], ['address.street', 'x'], ['address.city', 'Paris'], ['address.zip', '75001']]));
    expect(!empty.ok && empty.errors.items).toBe('Add at least 1 item');
    const missing = Invoice.parseForm(post([['customer', 'Acme'], ['items.0.sku', 'ABC-1'], ['items.0.quantity', '1'], ['items.0.price', '1']]));
    expect(!missing.ok && missing.errors).toMatchObject({ 'address.street': 'Required', 'address.city': 'Required', 'address.zip': 'Required' });
  });

  it('validates JSON (API) input the same way, and refuses oversize or hostile shapes', () => {
    const ok = Invoice.parse({ customer: 'Acme', address: { street: 's', city: 'Paris', zip: '75001' }, items: [{ sku: 'ABC-1', quantity: 3, price: '1.50' }] });
    expect(ok.ok).toBe(true);
    const bad = Invoice.parse({ customer: 'Acme', address: 'Paris', items: { 0: {} } });
    expect(!bad.ok && bad.errors).toEqual({ address: 'Expected an object', items: 'Expected a list' });
    const tooMany = Invoice.parse({ customer: 'Acme', address: { street: 's', city: 'Paris', zip: '75001' }, items: Array.from({ length: 21 }, () => ({ sku: 'ABC-1', quantity: 1, price: '1' })) });
    expect(!tooMany.ok && tooMany.errors.items).toBe('At most 20 items');
    const huge = Invoice.parseForm(post([['customer', 'Acme'], ['items.5000000.sku', 'ABC-1']]));
    expect(!huge.ok && huge.errors.items).toBe('At most 20 items');
    const proto = unflattenForm([['items.__proto__.polluted', 'x'], ['items.0.constructor.prototype.y', 'z'], ['items.0.sku', 'A']], 'items');
    expect(proto.value).toEqual([{ sku: 'A' }]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('useFieldArray adds and removes rows; the post re-numbers them and validates', async () => {
    let api!: ReturnType<typeof useFieldArray<{ sku: string; quantity: string }>>;
    function LineItems() {
      const items = useFieldArray([{ sku: 'ABC-1', quantity: '1' }]);
      api = items;
      const [, force] = useState(0);
      void force;
      return (
        <form>
          <input name="customer" defaultValue="Acme" />
          <input name="address.street" defaultValue="1 Main St" />
          <input name="address.city" defaultValue="Paris" />
          <input name="address.zip" defaultValue="75001" />
          {items.rows.map((row, i) => (
            <fieldset key={row.key} data-row={row.key}>
              <input name={fieldName('items', i, 'sku')} defaultValue={row.value.sku} />
              <input name={fieldName('items', i, 'quantity')} defaultValue={row.value.quantity} />
              <input name={fieldName('items', i, 'price')} defaultValue="5" />
            </fieldset>
          ))}
        </form>
      );
    }
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => root.render(<LineItems />));
    await act(async () => api.append({ sku: 'BAD', quantity: '2' }));
    await act(async () => api.append({ sku: 'XYZ-3', quantity: '0' }));
    const firstKey = el.querySelector('fieldset')!.getAttribute('data-row');
    const form = () => new FormData(el.querySelector('form')!);
    let r = Invoice.parseForm(form());
    expect(!r.ok && r.errors).toEqual({ 'items.1.sku': 'Invalid format', 'items.2.quantity': 'Must be at least 1' });
    // Removing the bad middle row re-numbers the last one to items.1.
    await act(async () => api.remove(1));
    expect(el.querySelectorAll('fieldset')).toHaveLength(2);
    expect(el.querySelector('fieldset')!.getAttribute('data-row')).toBe(firstKey);
    r = Invoice.parseForm(form());
    expect(!r.ok && r.errors).toEqual({ 'items.1.quantity': 'Must be at least 1' });
    await act(async () => api.remove(1));
    r = Invoice.parseForm(form());
    expect(r.ok && r.value.items.map((i) => i.sku)).toEqual(['ABC-1']);
    await act(async () => api.remove(0));
    r = Invoice.parseForm(form());
    expect(!r.ok && r.errors).toEqual({ items: 'Add at least 1 item' });
    await act(async () => root.unmount());
    el.remove();
  });
});
