import { describe, expect, it } from 'vitest';
import { inflateRawSync, crc32 } from 'node:zlib';
import { tableParams, visibleColumns } from './data-table';
import { openSqlite } from './db';
import { defineSchema, f } from './schema';
import { createRepository, tenantScope, type Repository } from './tenancy';
import { csvStream, exportResponse, exportRows, xlsxStream } from './table-export';

/** ROADMAP-2 goal 131: server-side DataTable at 100k rows, exports streamed. */
const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string(),
  total: f.money('EUR'),
  status: f.enum(['open', 'paid'] as const).default('open'),
}, { tenantColumn: 'tenant_id' });
const columns = [
  { key: 'customer', label: 'Customer', sortable: true },
  { key: 'total', label: 'Total', sortable: true },
  { key: 'status', label: 'Status' },
];
const params = tableParams(['customer', 'total'] as const);
const N = 100_000;

let shared: Promise<{ repo: Repository<typeof Order>; calls: () => number }> | null = null;
function seeded() {
  shared ??= (async () => {
    const db = await openSqlite(':memory:');
    await db.exec(Order.createTableSql('sqlite'));
    // 100k orders for tenant acme (+ 10 for another tenant that must not leak).
    await db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${N})
      INSERT INTO orders (id, tenant_id, customer, total, status)
      SELECT printf('o%06d', i), 'acme', printf('Customer %06d', i), i * 100 + 99, CASE WHEN i % 3 = 0 THEN 'paid' ELSE 'open' END FROM n`);
    await db.exec(`INSERT INTO orders (id, tenant_id, customer, total, status) SELECT 'x' || id, 'globex', '=HYPERLINK("http://evil")', 1, 'open' FROM orders LIMIT 10`);
    await db.exec('CREATE INDEX orders_customer ON orders (tenant_id, customer)');
    await db.exec(`UPDATE orders SET customer = '=cmd|'' /C calc''!A0' WHERE id = 'o000001'`);
    const inner = createRepository(db, Order);
    let n = 0;
    const repo = { ...inner, list: (...a: Parameters<typeof inner.list>) => { n++; return inner.list(...a); } } as Repository<typeof Order>;
    return { repo, calls: () => n };
  })();
  return shared;
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/** Minimal zip reader: central directory → inflated entries (checks CRCs). */
function unzip(buf: Buffer): Map<string, string> {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString();
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = inflateRawSync(buf.subarray(start, start + csize));
    expect(crc32(data)).toBe(crc);
    out.set(name, data.toString('utf-8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

describe('server-side DataTable at 100k rows (goal 131)', () => {
  it('pages, sorts and filters on the server with state in the URL', async () => {
    const { repo } = await seeded();
    const state = params.parse('page=500&pageSize=200&sort=total&dir=desc&cols=status&cols=customer&cols=bogus');
    const r = await repo.list(tenantScope('acme'), { sort: state.sort, dir: state.dir, q: state.q, searchFields: ['customer'], page: state.page, pageSize: state.pageSize });
    expect(r.total).toBe(N);
    expect(r.rows).toHaveLength(200);
    expect(r.rows[0].total.toDecimal()).toBe(String(N - 499 * 200) + '.99');
    expect(visibleColumns(columns, state).map((c) => c.key)).toEqual(['customer', 'status']);
    expect(params.href('/orders', state)).toBe('/orders?page=500&pageSize=200&sort=total&dir=desc&cols=status&cols=customer&cols=bogus');
    expect(visibleColumns(columns, params.parse('')).length).toBe(3);
    const found = await repo.list(tenantScope('acme'), { q: 'Customer 0999', searchFields: ['customer'], sort: 'customer', page: 1, pageSize: 200 });
    expect(found.total).toBe(100);
    expect(found.rows[0].customer).toBe('Customer 099900');
  }, 60_000);

  it('streams a 100k-row CSV: the first bytes go out before the table is read, formulas are neutralised', async () => {
    const { repo, calls } = await seeded();
    const before = calls();
    const state = params.parse('sort=customer&format=csv');
    const res = exportResponse('csv', columns, exportRows(repo, tenantScope('acme'), state), 'orders export.csv');
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="orders_export.csv"');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('Customer,Total,Status\r\n');
    // Only the first page has been read when the header is out.
    expect(calls() - before).toBeLessThanOrEqual(1);
    const rest: Uint8Array[] = [first.value!];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest.push(value);
    }
    const lines = Buffer.concat(rest).toString('utf-8').split('\r\n');
    expect(lines).toHaveLength(N + 2);
    expect(lines.at(-1)).toBe('');
    expect(lines[1]).toBe(`'=cmd|' /C calc'!A0,1.99,open`);
    expect(lines[2]).toBe('Customer 000002,2.99,open');
    expect(lines[N]).toBe('Customer 100000,10000099.99,open'.replace('10000099.99', String((N * 100 + 99) / 100)));
    // Keyset pages (goal 138): the last full page already knows it is the last.
    expect(calls() - before).toBe(N / 200);
    expect(lines.join('\n')).not.toContain('HYPERLINK');
  }, 60_000);

  it('streams a 100k-row XLSX that unzips to a valid sheet with only the visible columns', async () => {
    const { repo } = await seeded();
    const state = params.parse('sort=customer&format=xlsx&cols=customer&cols=total');
    const shown = visibleColumns(columns, state);
    const res = exportResponse('xlsx', shown, exportRows(repo, tenantScope('acme'), state), 'orders');
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="orders.xlsx"');
    const files = unzip(await readAll(res.body!));
    expect([...files.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml']);
    const sheet = files.get('xl/worksheets/sheet1.xml')!;
    expect(sheet.match(/<row /g)).toHaveLength(N + 1);
    expect(sheet).toContain('<row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve">Customer</t></is></c><c r="B1" t="inlineStr"><is><t xml:space="preserve">Total</t></is></c></row>');
    // A formula-looking value is an inline string, never a formula cell.
    expect(sheet).toContain(`<c r="A2" t="inlineStr"><is><t xml:space="preserve">=cmd|' /C calc'!A0</t></is></c><c r="B2"><v>1.99</v></c>`);
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain(`<c r="A100001" t="inlineStr"><is><t xml:space="preserve">Customer 100000</t></is></c>`);
    expect(sheet.endsWith('</sheetData></worksheet>')).toBe(true);
  }, 60_000);

  it('csvStream and xlsxStream also take plain arrays; cancelling stops reading', async () => {
    const csv = (await readAll(csvStream(columns, [{ customer: 'a,b', total: 1, status: 'open' }]))).toString();
    expect(csv).toBe('Customer,Total,Status\r\n"a,b",1,open\r\n');
    let pulled = 0;
    async function* endless() { for (;;) { pulled++; yield { customer: 'x', total: 1, status: 'open' }; } }
    const reader = xlsxStream(columns, endless()).getReader();
    for (let i = 0; i < 7; i++) await reader.read();
    await reader.cancel();
    const at = pulled;
    await new Promise((r) => setTimeout(r, 20));
    expect(pulled).toBe(at);
    expect(pulled).toBeLessThan(5000);
  });
});
