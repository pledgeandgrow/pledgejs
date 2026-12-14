import { describe, expect, expectTypeOf, it } from 'vitest';
import { Money } from './money';
import { defineSchema, f, type InferInput, type InferRow } from './schema';

const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ min: 2, max: 50 }).label('Customer name'),
  email: f.email().pii(),
  quantity: f.int({ min: 1, max: 100 }),
  total: f.money('EUR'),
  status: f.enum(['open', 'paid', 'refunded'] as const).default('open'),
  gift: f.boolean(),
  note: f.text().optional(),
  shipped_on: f.date().optional(),
});

describe('defineSchema (ROADMAP goal 64): one schema → row, input, validation, form, SQL, URL', () => {
  it('derives row and input TypeScript types', () => {
    type Row = InferRow<typeof Order>;
    type Input = InferInput<typeof Order>;
    expectTypeOf<Row['id']>().toEqualTypeOf<string>();
    expectTypeOf<Row['total']>().toEqualTypeOf<Money>();
    expectTypeOf<Row['status']>().toEqualTypeOf<'open' | 'paid' | 'refunded'>();
    expectTypeOf<Row['note']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Input>().not.toHaveProperty('id');
    expectTypeOf<Input['quantity']>().toEqualTypeOf<number>();
    expectTypeOf<Input>().toMatchTypeOf<{ customer: string; email: string; status?: 'open' | 'paid' | 'refunded' }>();
  });

  it('validates API JSON: unknown keys dropped, generated id ignored, errors per field', () => {
    const ok = Order.parse({ id: 'evil', customer: ' Ada ', email: 'ada@example.com', quantity: 2, total: '10.50', gift: false, extra: 1 });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value).not.toHaveProperty('id');
      expect(ok.value).not.toHaveProperty('extra');
      expect(ok.value.customer).toBe('Ada');
      expect(ok.value.status).toBe('open');
      expect(ok.value.total.equals(Money.of('10.50', 'EUR'))).toBe(true);
    }
    const bad = Order.parse({ customer: 'A', email: 'nope', quantity: 1.5, total: 10.5, status: 'lost', gift: 'yes' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(Object.keys(bad.errors).sort()).toEqual(['customer', 'email', 'gift', 'quantity', 'status', 'total']);
    }
    expect(Order.parse('x').ok).toBe(false);
    expect(Order.parse({ quantity: 5 }, { partial: true })).toEqual({ ok: true, value: { quantity: 5 } });
  });

  it('validates form posts with string coercion (checkbox absent = false)', () => {
    const fd = new FormData();
    fd.set('customer', 'Ada');
    fd.set('email', 'ada@example.com');
    fd.set('quantity', '3');
    fd.set('total', '99.90');
    const r = Order.parseForm(fd);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toMatchObject({ quantity: 3, gift: false, status: 'open' });
    const bad = Order.parseForm({ customer: 'Ada', email: 'ada@example.com', quantity: '3abc', total: '1', gift: 'on' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors).toEqual({ quantity: 'Expected a number' });
  });

  it('produces form field descriptors (money as decimal text, never type=number)', () => {
    const fields = Order.formFields();
    expect(fields.map((x) => x.name)).not.toContain('id');
    const byName = Object.fromEntries(fields.map((x) => [x.name, x]));
    expect(byName.customer).toMatchObject({ label: 'Customer name', input: 'text', required: true, minLength: 2, maxLength: 50 });
    expect(byName.email).toMatchObject({ input: 'email', pii: true });
    expect(byName.total).toMatchObject({ input: 'text', inputMode: 'decimal', currency: 'EUR' });
    expect(byName.status).toMatchObject({ input: 'select', options: ['open', 'paid', 'refunded'], required: false, defaultValue: 'open' });
    expect(byName.gift).toMatchObject({ input: 'checkbox', required: false });
    expect(byName.note.input).toBe('textarea');
    expect(Order.piiFields).toEqual(['email']);
  });

  it('produces the DB table and converts rows both ways', () => {
    expect(Order.createTableSql('postgres')).toContain('"total" BIGINT NOT NULL');
    expect(Order.createTableSql('postgres')).toContain('"id" TEXT PRIMARY KEY');
    expect(Order.createTableSql('sqlite')).toContain('"gift" INTEGER NOT NULL');
    const row = Order.toRow({ total: Money.of('1.23', 'EUR'), gift: true, shipped_on: new Date('2026-01-02T00:00:00Z') }, 'sqlite');
    expect(row).toEqual({ total: 123n, gift: 1, shipped_on: '2026-01-02T00:00:00.000Z' });
    const back = Order.fromRow({ ...row, id: 'o1' });
    expect(back.total.toDecimal()).toBe('1.23');
    expect(back.gift).toBe(true);
    expect(back.shipped_on).toEqual(new Date('2026-01-02T00:00:00Z'));
    const withTenant = defineSchema('notes', { id: f.id() }, { tenantColumn: 'tenant_id' });
    expect(withTenant.createTableSql('sqlite')).toBe('CREATE TABLE IF NOT EXISTS "notes" ("tenant_id" TEXT NOT NULL, "id" TEXT PRIMARY KEY)');
  });

  it('derives typed URL filter params', () => {
    const P = Order.searchParams(['status', 'quantity']);
    expect(P.parse('status=paid&quantity=2')).toEqual({ status: 'paid', quantity: 2 });
    expect(P.parse('status=hacked&quantity=x')).toEqual({ status: undefined, quantity: undefined });
  });

  it('refuses names that are not safe SQL identifiers', () => {
    expect(() => defineSchema('orders; drop', {})).toThrow(/identifier/);
    expect(() => defineSchema('orders', { 'a"b': f.string() })).toThrow(/identifier/);
  });
});

describe('NUL characters (found by the goal 140 property test)', () => {
  it('text fields refuse NUL instead of storing a truncated value', () => {
    const S = defineSchema('nul_check', { title: f.string(), body: f.text() });
    expect(S.parse({ title: 'a\0b', body: 'ok' })).toMatchObject({ ok: false, errors: { title: 'Must not contain NUL characters' } });
    expect(S.parse({ title: 'ok', body: 'x\0' }).ok).toBe(false);
  });
});
