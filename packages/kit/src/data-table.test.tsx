import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { csvResponse, loadTable, tableParams, toCsv } from './data-table';
import { openSqlite } from './db';
import { Money } from './money';
import { DataTable } from './react';
import { defineSchema, f } from './schema';
import { defineSearchParams, sp } from './search-params';
import { createRepository, tenantScope } from './tenancy';

const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string(),
  total: f.money('EUR'),
  status: f.enum(['open', 'paid'] as const).default('open'),
}, { tenantColumn: 'tenant_id' });

const params = tableParams(['customer', 'total'] as const, { pageSize: 2 });
const columns = [
  { key: 'customer', label: 'Customer', sortable: true },
  { key: 'total', label: 'Total', sortable: true },
  { key: 'status', label: 'Status' },
];

async function seeded() {
  const db = await openSqlite(':memory:');
  await db.exec(Order.createTableSql('sqlite'));
  const repo = createRepository(db, Order);
  const acme = tenantScope('acme');
  for (const [c, t] of [['Ada', '10'], ['Bob', '30'], ['Cy', '20'], ['=HYPERLINK("http://evil")', '1']] as const) {
    await repo.create(acme, { customer: c, total: Money.of(t, 'EUR') });
  }
  return { repo, acme };
}

describe('DataTable (ROADMAP goal 68)', () => {
  it('keeps table state in validated URL params', () => {
    expect(params.parse('page=2&sort=total&dir=desc&q=ad')).toEqual({ page: 2, pageSize: 2, sort: 'total', dir: 'desc', q: 'ad', format: 'html', cols: [] });
    expect(params.parse('sort=password&dir=sideways&pageSize=99999')).toMatchObject({ sort: 'customer', dir: 'asc', pageSize: 2 });
  });

  it('loads a page server-side with sort/filter through the tenant-scoped repository', async () => {
    const { repo, acme } = await seeded();
    const state = params.parse('sort=total&dir=desc');
    const { rows, total } = await loadTable(repo, acme, state);
    expect(total).toBe(4);
    expect(rows.map((r) => r.customer)).toEqual(['Bob', 'Cy']);
    const searched = await loadTable(repo, acme, params.parse('q=ad'), { searchFields: ['customer'] });
    expect(searched.rows.map((r) => r.customer)).toEqual(['Ada']);
    const csvAll = await loadTable(repo, acme, params.parse('format=csv'));
    expect(csvAll.rows).toHaveLength(4);
  });

  it('renders sort links, pagination and export from URL state (works without JS)', async () => {
    const { repo, acme } = await seeded();
    const state = params.parse('page=1&sort=total&dir=desc');
    const { rows, total } = await loadTable(repo, acme, state);
    const html = renderToString(<DataTable columns={columns} rows={rows} total={total} state={state} params={params} basePath="/orders" rowKey="id" />);
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain('href="/orders?sort=total"');
    expect(html).toContain('href="/orders?page=2&amp;sort=total&amp;dir=desc"');
    expect(html).toContain('Page <!-- -->1<!-- --> of <!-- -->2');
    expect(html).toContain('href="/orders?sort=total&amp;dir=desc&amp;format=csv"');
    expect(html).toMatch(/<form[^>]*method="get"[^>]*action="\/orders"|<form[^>]*action="\/orders"[^>]*method="get"/);
    expect(html).toContain('€30.00');
  });

  it('exports CSV with formula-injection protection and safe headers', async () => {
    const { repo, acme } = await seeded();
    const { rows } = await loadTable(repo, acme, params.parse('format=csv&sort=customer'));
    const csv = toCsv(columns, rows);
    expect(csv.split('\r\n')[0]).toBe('Customer,Total,Status');
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")",1.00,open`);
    expect(csv).toContain('Ada,10.00,open');
    const res = csvResponse(csv, 'orders "2026".csv');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="orders__2026_.csv"');
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  });
});

describe('DataTable details', () => {
  const Shipment = tableParams(['name', 'sent'] as const);
  const custom = defineSearchParams({ ...Shipment.spec, status: sp.enum(['all', 'late'] as const).default('all') });
  const render = (query: string, rows: Record<string, unknown>[] = []) => {
    const state = custom.parse(query);
    return renderToString(<DataTable columns={[{ key: 'name', label: 'Name' }, { key: 'sent', label: 'Sent' }, { key: 'actions', label: '' }]} rows={rows} total={rows.length} state={state} params={custom} basePath="/s" />);
  };

  it('shows dates to people and keeps the exact value for programs; CSV stays ISO', () => {
    const rows = [{ name: 'a', sent: new Date('2026-12-23') }, { name: 'b', sent: new Date('2026-12-23T14:05:09Z') }, { name: 'c', sent: new Date(NaN) }];
    const html = render('', rows);
    expect(html).toContain('<td><time dateTime="2026-12-23T00:00:00.000Z">2026-12-23</time></td>');
    expect(html).toContain('<td><time dateTime="2026-12-23T14:05:09.000Z">2026-12-23 14:05 UTC</time></td>');
    expect(html).toContain('<td>c</td><td></td>');
    expect(toCsv([{ key: 'sent', label: 'Sent' }], rows)).toBe('Sent\r\n2026-12-23T00:00:00.000Z\r\n2026-12-23T14:05:09.000Z\r\n\r\n');
  });

  it('every checkbox of the column picker has a name, also for a column without a heading', () => {
    const picker = render('').match(/<label>.*?<\/label>/g)!.map((l) => l.replace(/<[^>]*>/g, '').trim());
    expect(picker).toEqual(['Name', 'Sent', 'actions']);
  });

  it('a search keeps the custom filters, page size and columns, and starts at page 1', () => {
    const form = /<form[^>]*role="search".*?<\/form>/.exec(render('status=late&pageSize=50&cols=name&sort=sent&dir=desc&page=3&q=x'))![0];
    const hidden = [...form.matchAll(/type="hidden" name="(\w+)" value="(\w+)"/g)].map((m) => `${m[1]}=${m[2]}`).sort();
    expect(hidden).toEqual(['cols=name', 'dir=desc', 'pageSize=50', 'sort=sent', 'status=late']);
  });
});
