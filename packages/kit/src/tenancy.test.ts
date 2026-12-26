import { describe, expect, it, vi } from 'vitest';
import { action } from './action';
import { apiRoute } from './api-route';
import { acrossTenants, fromPlaceholders, openSqlite, postgresAdapter } from './db';
import { Money } from './money';
import { HttpError, httpErrorResponse, ValidationError } from './permissions';
import { defineSchema, f } from './schema';
import { createRepository, GLOBAL_SCOPE, tenantScope, TenantScopeError } from './tenancy';

const Invoice = defineSchema('invoices', {
  id: f.id(),
  customer: f.string(),
  total: f.money('EUR'),
  status: f.enum(['draft', 'sent', 'paid'] as const).default('draft'),
}, { tenantColumn: 'tenant_id' });

const Country = defineSchema('countries', { id: f.id(), name: f.string() });

async function setup() {
  const db = await openSqlite(':memory:');
  await db.exec(Invoice.createTableSql('sqlite'));
  await db.exec(Country.createTableSql('sqlite'));
  return { db, invoices: createRepository(db, Invoice) };
}

const acme = tenantScope('acme');
const globex = tenantScope('globex');

describe('multi-tenancy (ROADMAP goal 76)', () => {
  it('a cross-tenant read returns nothing: get, list, update and delete are all scoped', async () => {
    const { invoices } = await setup();
    const a = await invoices.create(acme, { customer: 'Ada', total: Money.of('100.00', 'EUR') });
    await invoices.create(globex, { customer: 'Bob', total: Money.of('5.00', 'EUR') });

    expect((await invoices.get(acme, a.id))?.customer).toBe('Ada');
    // The cross-tenant read: globex asks for acme's invoice by id.
    expect(await invoices.get(globex, a.id)).toBeNull();
    const globexList = await invoices.list(globex);
    expect(globexList.rows.map((r) => r.customer)).toEqual(['Bob']);
    expect(globexList.total).toBe(1);
    expect(await invoices.update(globex, a.id, { status: 'paid' })).toBeNull();
    expect(await invoices.remove(globex, a.id)).toBe(false);
    expect((await invoices.get(acme, a.id))?.status).toBe('draft');
  });

  it('every repository call must carry a TenantScope', async () => {
    const { invoices } = await setup();
    await expect(invoices.list(undefined as never)).rejects.toBeInstanceOf(TenantScopeError);
    await expect(invoices.list(GLOBAL_SCOPE)).rejects.toThrow(/TenantScope/);
    await expect(invoices.get({ tenantId: 'acme' } as never, 'x')).rejects.toBeInstanceOf(TenantScopeError);
    await expect(invoices.create(GLOBAL_SCOPE, { customer: 'x', total: Money.of('1', 'EUR') })).rejects.toBeInstanceOf(TenantScopeError);
    expect(() => tenantScope("acme' OR 1=1")).toThrow(TenantScopeError);
  });

  it('the tenant id cannot be smuggled in through input', async () => {
    const { db, invoices } = await setup();
    await invoices.create(acme, { customer: 'Ada', total: Money.of('1', 'EUR'), tenant_id: 'globex' } as never);
    const rows = await db.query<{ tenant_id: string }>(acrossTenants('the test looks for a row in another tenant', fromPlaceholders('SELECT tenant_id FROM invoices', [])));
    expect(rows).toEqual([{ tenant_id: 'acme' }]);
  });

  it('every generated statement filters by tenant (checked against a recording driver)', async () => {
    const texts: string[] = [];
    const db = postgresAdapter({ async query(text: string) { texts.push(text); return { rows: [{ n: 0 }], rowCount: 0 }; } });
    const repo = createRepository(db, Invoice);
    await repo.list(acme, { q: 'x', searchFields: ['customer'], sort: 'total', dir: 'desc' });
    await repo.get(acme, 'i1');
    await repo.update(acme, 'i1', { status: 'paid' });
    await repo.remove(acme, 'i1');
    for (const t of texts.filter((x) => !x.startsWith('INSERT'))) expect(t).toMatch(/"tenant_id" = \$\d/);
  });

  it('global tables require the explicit GLOBAL_SCOPE', async () => {
    const { db } = await setup();
    const countries = createRepository(db, Country);
    await countries.create(GLOBAL_SCOPE, { name: 'France' });
    expect((await countries.list(GLOBAL_SCOPE)).rows.map((r) => r.name)).toEqual(['France']);
    await expect(countries.list(acme)).rejects.toThrow(/GLOBAL_SCOPE/);
  });

  it('lists with server pagination, allow-listed sort and escaped search', async () => {
    const { invoices } = await setup();
    for (const [c, t] of [['Ada', '3'], ['Bob', '1'], ['Cy', '2'], ['100%_off', '9']] as const) {
      await invoices.create(acme, { customer: c, total: Money.of(t, 'EUR') });
    }
    const page = await invoices.list(acme, { sort: 'total', dir: 'desc', page: 1, pageSize: 2 });
    expect(page.rows.map((r) => r.customer)).toEqual(['100%_off', 'Ada']);
    expect(page.total).toBe(4);
    const p2 = await invoices.list(acme, { sort: 'total', dir: 'desc', page: 2, pageSize: 2 });
    expect(p2.rows.map((r) => r.total.toDecimal())).toEqual(['2.00', '1.00']);
    expect((await invoices.list(acme, { q: '%', searchFields: ['customer'] })).rows.map((r) => r.customer)).toEqual(['100%_off']);
    // Unknown sort column falls back to the primary key instead of reaching SQL.
    await expect(invoices.list(acme, { sort: 'total; DROP TABLE invoices' })).resolves.toMatchObject({ total: 4 });
    expect((await invoices.list(acme, { filters: { status: 'draft' } })).total).toBe(4);
  });
});

describe('input that does not fit the schema', () => {
  it('create() and update() reject with a 422 that names the refused fields, not the table or the rest of the row', async () => {
    const { invoices } = await setup();
    const { id } = await invoices.create(acme, { customer: 'Ada', total: Money.of('3', 'EUR') });
    for (const refused of [() => invoices.create(acme, { customer: 'secret-value', total: 'nope' } as never), () => invoices.update(acme, id, { total: 'nope' } as never)]) {
      const err = await refused().then(() => null, (e: unknown) => e as ValidationError);
      expect(err).toBeInstanceOf(ValidationError);
      expect(err).toBeInstanceOf(HttpError);
      const res = httpErrorResponse(err);
      expect(res.status).toBe(422);
      const body = await res.text();
      expect(JSON.parse(body)).toEqual({ error: 'Validation failed', errors: { total: expect.any(String) } });
      expect(body + err!.message).not.toMatch(/invoices|secret-value/);
    }
    expect((await invoices.list(acme)).total).toBe(1);
  });

  it('actions and API routes answer with the usual form errors', async () => {
    const { invoices } = await setup();
    const save = action({ name: 'invoice.save', input: defineSchema('save', { customer: f.string(), total: f.string() }), audit: false }, async (input) => invoices.create(acme, input as never));
    expect(await save.run({ customer: 'Ada', total: 'nope' })).toMatchObject({ ok: false, status: 422, error: 'Validation failed', errors: { total: expect.any(String) } });

    // A column the app fills in itself: the sender hears nothing of it, the log does.
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const own = action({ name: 'invoice.own', input: defineSchema('own', { customer: f.string() }), audit: false }, async (input) => invoices.create(acme, { ...input, total: 'nope' } as never));
    expect(await own.run({ customer: 'Ada' })).toMatchObject({ ok: false, status: 422, errors: {} });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/action "invoice\.own".*total: /));
    log.mockRestore();

    const route = apiRoute({ method: 'POST', path: '/api/invoices', output: 'empty' }, async () => { await invoices.create(acme, { customer: 'Ada' } as never); });
    const res = await route.handle(new Request('http://localhost/api/invoices', { method: 'POST' }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Validation failed', errors: { total: 'Required' } });
  });
});
