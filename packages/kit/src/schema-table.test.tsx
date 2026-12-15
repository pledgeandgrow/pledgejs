// @vitest-environment node
/**
 * Tables and forms from the schema, for one viewer at a time: columns,
 * rows, sort options and form fields follow `.readable()` / `.writable()`,
 * and `action()` enforces the write side. Real SQLite, real repository.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { action, issueCsrfToken } from './action';
import { createAuditLog } from './audit';
import { formatCellAs } from './data-table';
import { openSqlite, type Database } from './db';
import { columnsFor, formFieldsFor, unwritableFields } from './field-visibility';
import { definePermissions } from './permissions';
import { DataTable } from './react';
import { defineSchema, f } from './schema';
import { defineTable, readSelection } from './schema-table';
import { createRepository, tenantScope } from './tenancy';

const Orders = defineSchema('orders', {
  id: f.id(),
  title: f.string({ min: 3 }).label('Order'),
  status: f.enum(['open', 'closed'] as const),
  due: f.date().optional(),
  cost: f.number().optional().readable('orders.cost').writable('orders.price'),
  approved: f.boolean().writable('orders.approve'),
  notes: f.text().optional().pii(),
}, { tenantColumn: 'tenant_id' });

const permissions = definePermissions({
  roles: {
    manager: ['orders.read', 'orders.cost', 'orders.price', 'orders.approve'],
    clerk: ['orders.read'],
  },
});
const scope = tenantScope('tenant-1');
const as = (role: string) => ({ user: { id: role, role }, tenant: scope });
const audit = { log: createAuditLog() };

let db: Database;
beforeEach(async () => {
  db = await openSqlite(':memory:');
  await db.exec(Orders.createTableSql('sqlite'));
});

afterEach(async () => { await db.close(); });

describe('columns and fields from the schema', () => {
  it('tableColumns describes every scalar field once', () => {
    expect(Orders.tableColumns().map((c) => [c.key, c.label, c.kind])).toEqual([
      ['id', 'Id', 'id'], ['title', 'Order', 'string'], ['status', 'Status', 'enum'], ['due', 'Due', 'date'],
      ['cost', 'Cost', 'number'], ['approved', 'Approved', 'boolean'], ['notes', 'Notes', 'text'],
    ]);
  });

  it('leaves out what the viewer may not read or set', () => {
    expect(columnsFor(Orders, as('manager'), permissions).map((c) => c.key)).toContain('cost');
    expect(columnsFor(Orders, as('clerk'), permissions).map((c) => c.key)).not.toContain('cost');
    expect(unwritableFields(Orders, as('clerk'), permissions)).toEqual(['cost', 'approved']);
    expect(formFieldsFor(Orders, as('manager'), permissions).map((d) => d.name)).toEqual(['title', 'status', 'due', 'cost', 'approved', 'notes']);
    expect(formFieldsFor(Orders, as('clerk'), permissions).map((d) => d.name)).toEqual(['title', 'status', 'due', 'notes']);
    // Fails closed without a user.
    expect(formFieldsFor(Orders, {}, permissions).map((d) => d.name)).toEqual(['title', 'status', 'due', 'notes']);
  });

  it('dates render the same on server and client', () => {
    expect(formatCellAs('date', new Date('2026-12-15T23:30:00Z'))).toBe('2026-12-15');
    expect(formatCellAs('date', '2026-12-15T00:00:00.000Z')).toBe('2026-12-15');
    expect(formatCellAs('date', 'not a date')).toBe('not a date');
    expect(formatCellAs('boolean', true)).toBe('yes');
  });
});

describe('defineTable', () => {
  const seed = async () => {
    const orders = createRepository(db, Orders);
    await orders.create(scope, { title: 'Alpha', status: 'open', cost: 30, approved: false, due: new Date('2026-12-20T00:00:00Z') });
    await orders.create(scope, { title: 'Bravo', status: 'closed', cost: 10, approved: true });
    return orders;
  };

  it('gives each viewer their own columns and rows, ready for <DataTable>', async () => {
    const table = defineTable(await seed(), { permissions, columns: ['title', 'status', 'due', 'cost'], labels: { cost: 'Cost (EUR)' }, defaultSort: 'title' });
    const state = table.params.parse(new URLSearchParams());
    const forManager = await table.load(as('manager'), state);
    const forClerk = await table.load(as('clerk'), state);
    expect(forManager.columns.map((c) => c.label)).toEqual(['Order', 'Status', 'Due', 'Cost (EUR)']);
    expect(forClerk.columns.map((c) => c.key)).toEqual(['title', 'status', 'due']);
    expect(forManager.rows.map((r) => r.cost)).toEqual([30, 10]);
    expect(forClerk.rows.every((r) => !('cost' in r))).toBe(true);
    expect(forClerk.total).toBe(2);

    const html = renderToStaticMarkup(
      <DataTable {...forClerk} rows={forClerk.rows} state={state} params={table.params} basePath="/orders"
        cells={{ status: (r) => <b>{String(r.status).toUpperCase()}</b> }} />,
    );
    expect(html).toContain('<b>OPEN</b>');
    expect(html).toContain('2026-12-20');
    expect(html).not.toContain('Cost');
    expect(html).not.toMatch(/>30<|>10</);
    expect(renderToStaticMarkup(<DataTable {...forManager} state={state} params={table.params} basePath="/orders" />)).toContain('Cost (EUR)');
  });

  it('refuses to sort or filter by a column the viewer may not read', async () => {
    const table = defineTable(await seed(), { permissions });
    const byCost = table.params.parse(new URLSearchParams('sort=cost'));
    expect(byCost.sort).toBe('cost');
    expect((await table.load(as('manager'), byCost)).rows.map((r) => r.title)).toEqual(['Bravo', 'Alpha']);
    await expect(table.load(as('clerk'), byCost)).rejects.toMatchObject({ status: 403 });
    await expect(table.load(as('clerk'), table.params.parse(new URLSearchParams()), { filters: { cost: 10 } })).rejects.toMatchObject({ status: 403 });
  });

  it('searches plain text fields by default, never personal data', async () => {
    const orders = await seed();
    await orders.create(scope, { title: 'Charlie', status: 'open', approved: false, notes: 'alpha customer called' });
    const table = defineTable(orders, { permissions });
    const found = await table.load(as('manager'), table.params.parse(new URLSearchParams('q=alpha')));
    expect(found.rows.map((r) => r.title)).toEqual(['Alpha']);
  });

  it('checks its options when defined', async () => {
    const orders = createRepository(db, Orders);
    expect(() => defineTable(orders)).toThrow(/needs "permissions"/);
    expect(() => defineTable(orders, { permissions, columns: ['nope'] })).toThrow(/unknown or unsupported column/);
    expect(() => defineTable(orders, { permissions, defaultSort: 'nope' })).toThrow(/defaultSort/);
  });
});

describe('grouping, pinning, widths and selection', () => {
  const seedMany = async () => {
    const orders = createRepository(db, Orders);
    for (const [title, status, cost] of [['Echo', 'open', 5], ['Alpha', 'closed', 30], ['Delta', 'open', 20], ['Bravo', 'closed', 10], ['Charlie', 'open', 15]] as const) {
      await orders.create(scope, { title, status, cost, approved: false });
    }
    return orders;
  };

  it('groups across pages with true counts, and sorts inside each group', async () => {
    const table = defineTable(await seedMany(), { permissions, columns: ['title', 'status', 'cost'], pageSize: 4 });
    const state = table.params.parse(new URLSearchParams('group=status&sort=cost&dir=desc'));
    const view = await table.load(as('manager'), state);
    // closed first (database order), each group ordered by cost descending.
    expect(view.rows.map((r) => r.title)).toEqual(['Alpha', 'Bravo', 'Delta', 'Charlie']);
    expect(view.groupCounts).toEqual({ closed: 2, open: 3 });
    const html = renderToStaticMarkup(<DataTable {...view} state={state} params={table.params} basePath="/orders" />);
    expect(html.match(/data-group-header/g)).toHaveLength(2);
    expect(html).toContain('Status: closed (2)');
    // Only two of the three open rows are on this page; the header still says 3.
    expect(html).toContain('Status: open (3)');
    expect(html).toMatch(/<option value="status" selected="">Status<\/option>/);
    const page2 = await table.load(as('manager'), table.params.parse(new URLSearchParams('group=status&sort=cost&dir=desc&page=2')));
    expect(page2.rows.map((r) => r.title)).toEqual(['Echo']);
  });

  it('counts groups under the same search and tenant as the rows', async () => {
    const orders = await seedMany();
    await createRepository(db, Orders).create(tenantScope('tenant-2'), { title: 'Other', status: 'open', approved: false });
    expect(await orders.countBy(scope, 'status')).toEqual([{ value: 'closed', count: 2 }, { value: 'open', count: 3 }]);
    expect(await orders.countBy(scope, 'status', { q: 'a', searchFields: ['title'] })).toEqual([{ value: 'closed', count: 2 }, { value: 'open', count: 2 }]);
    await expect(orders.countBy(scope, 'nope')).rejects.toThrow(/no field/);
  });

  it('refuses to group by a column the viewer may not read, and ignores an unknown one', async () => {
    const table = defineTable(await seedMany(), { permissions });
    await expect(table.load(as('clerk'), table.params.parse(new URLSearchParams('group=cost')))).rejects.toMatchObject({ status: 403 });
    const view = await table.load(as('clerk'), table.params.parse(new URLSearchParams('group=nope')));
    expect(view.groupCounts).toBeUndefined();
    expect(view.rows).toHaveLength(5);
  });

  it('pins columns to the left at the sum of the widths before them', async () => {
    const table = defineTable(await seedMany(), { permissions, columns: ['title', 'status', 'cost'] });
    const state = table.params.parse(new URLSearchParams('pin=status&pin=title&w=title:240&w=cost:9999&w=nope:100&w=status:abc'));
    const view = await table.load(as('manager'), state);
    const html = renderToStaticMarkup(<DataTable {...view} state={state} params={table.params} basePath="/orders" resizable />);
    // Pinned columns come first, in table order: title (240 wide), then status at 240.
    expect(html).toMatch(/<th scope="col" data-col="title" data-pinned="" style="position:sticky;left:0;/);
    expect(html).toMatch(/<th scope="col" data-col="status" data-pinned="" style="position:sticky;left:240px;/);
    expect(html).not.toMatch(/data-col="cost" data-pinned/);
    // Widths: set, default for the unset pinned one, clamped for the oversized one.
    expect(html).toContain('<col data-col="title" style="width:240px"/>');
    expect(html).toContain('<col data-col="status" style="width:160px"/>');
    expect(html).toContain('<col data-col="cost" style="width:960px"/>');
    expect(html).toContain('table-layout:fixed;width:1360px;border-spacing:0');
    expect(html).toContain('data-pledge-table-scroll');
    expect(html.match(/role="separator"/g)).toHaveLength(3);
    // Every link keeps the layout.
    expect(html).toMatch(/href="\/orders\?[^"]*pin=title[^"]*w=title%3A240/);
    // A plain table has no fixed layout and no inline widths.
    const plain = renderToStaticMarkup(<DataTable {...view} state={table.params.parse(new URLSearchParams())} params={table.params} basePath="/orders" />);
    expect(plain).not.toContain('table-layout');
    expect(plain).toContain('<col data-col="title"/>');
  });

  it('renders row selection as a plain POST form and reads it back', async () => {
    const table = defineTable(await seedMany(), { permissions, columns: ['title'] });
    const state = table.params.parse(new URLSearchParams());
    const view = await table.load(as('manager'), state);
    const { token, setCookie } = issueCsrfToken();
    const html = renderToStaticMarkup(
      <DataTable {...view} state={state} params={table.params} basePath="/orders"
        selection={{ action: '/orders/bulk', csrfToken: token, actions: [{ value: 'close', label: 'Close' }, { value: 'delete', label: 'Delete' }] }} />,
    );
    expect(html).toContain('<form data-pledge-selection="" action="/orders/bulk" method="post">');
    expect(html.match(/name="ids"/g)).toHaveLength(5);
    expect(html).toContain('<button type="submit" value="close" name="_bulk">Close</button>');
    expect(html).toContain('data-select-all');
    expect(() => renderToStaticMarkup(
      <DataTable {...view} state={state} params={table.params} basePath="/orders" selection={{ action: 'https://evil.test', csrfToken: token, actions: [] }} />,
    )).toThrow(/same-origin/);

    const ids = view.rows.slice(0, 2).map((r) => String(r.id));
    const post = (fields: Array<[string, string]>, cookie = setCookie.split(';')[0]) => {
      const body = new FormData();
      for (const [k, v] of fields) body.append(k, v);
      return new Request('http://app.test/orders/bulk', { method: 'POST', body, headers: { cookie } });
    };
    const good: Array<[string, string]> = [['_csrf', token], ['_bulk', 'close'], ['ids', ids[0]], ['ids', ids[1]], ['ids', ids[0]]];
    expect(await readSelection(post(good), ['close', 'delete'])).toEqual({ ok: true, action: 'close', ids });
    expect(await readSelection(post(good, ''), ['close'])).toMatchObject({ ok: false, status: 403 });
    expect(await readSelection(post([['_csrf', token], ['_bulk', 'drop'], ['ids', ids[0]]]), ['close'])).toMatchObject({ ok: false, status: 400 });
    expect(await readSelection(post([['_csrf', token], ['_bulk', 'close']]), ['close'])).toMatchObject({ ok: false, status: 422 });
    expect(await readSelection(new Request('http://app.test/orders/bulk'), ['close'])).toMatchObject({ ok: false, status: 405 });
  });
});

describe('.writable(): enforced by action()', () => {
  const Patch = defineSchema('order_patch', {
    id: f.string(),
    title: f.string().optional(),
    cost: f.number().optional().writable('orders.price'),
    approved: f.boolean().writable('orders.approve'),
  });
  const calls: Array<Record<string, unknown>> = [];
  const patch = action({ name: 'orders.patch', input: Patch, permissions, audit }, (input) => { calls.push({ ...input }); return input.id; });
  beforeEach(() => { calls.length = 0; });

  it('answers 403 when a field the actor may not set is submitted, as JSON or as a form', async () => {
    expect(await patch.run({ id: '1', cost: 1 }, as('clerk'))).toMatchObject({ ok: false, status: 403, errors: { cost: expect.any(String) } });
    const form = new FormData();
    form.set('id', '1');
    form.set('approved', 'on');
    expect(await patch.run(form, as('clerk'))).toMatchObject({ ok: false, status: 403 });
    expect(await patch.run({ id: '1', cost: 1 }, {})).toMatchObject({ ok: false, status: 403 });
    expect(calls).toEqual([]);
  });

  it('removes locked fields from the input, so an unchecked box cannot overwrite them', async () => {
    const form = new FormData();
    form.set('id', '1');
    form.set('title', 'New');
    expect((await patch.run(form, as('clerk'))).ok).toBe(true);
    expect(calls).toEqual([{ id: '1', title: 'New' }]);
  });

  it('passes everything through for an actor with the permissions', async () => {
    expect((await patch.run({ id: '1', cost: 5, approved: true }, as('manager'))).ok).toBe(true);
    expect(calls).toEqual([{ id: '1', cost: 5, approved: true }]);
  });

  it('a required locked field is simply absent from the input of an actor who may not set it', async () => {
    const Create = defineSchema('order_create', { title: f.string(), cost: f.number().writable('orders.price') });
    const seen: Array<Record<string, unknown>> = [];
    const create = action({ name: 'orders.create', input: Create, permissions, audit }, (input) => { seen.push({ ...input }); return 1; });
    expect((await create.run({ title: 'A' }, as('clerk'))).ok).toBe(true);
    expect(seen).toEqual([{ title: 'A' }]);
    // The actor who may set it must still provide it.
    expect(await create.run({ title: 'A' }, as('manager'))).toMatchObject({ ok: false, status: 422, errors: { cost: expect.any(String) } });
    expect((await create.run({ title: 'A', cost: 3 }, as('manager'))).ok).toBe(true);
  });

  it('refuses a definition it cannot enforce', () => {
    expect(() => action({ name: 'x', input: Patch, audit }, () => 1)).toThrow(/needs "permissions"/);
    expect(() => f.string().writable('nope *')).toThrow(/invalid permission/);
  });
});

