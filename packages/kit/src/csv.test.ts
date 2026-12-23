import { describe, expect, it } from 'vitest';
import { CsvError, importCsv, parseCsv } from './csv-import';
import { toCsv } from './data-table';
import { Money } from './money';
import { defineSchema, f } from './schema';
import { csvStream, xlsxStream } from './table-export';

const columns = [{ key: 'name', label: 'Name' }, { key: 'n', label: 'Change' }, { key: 'total', label: 'Total' }];
const rows = [{ name: '-1+cmd|x', n: -5, total: Money.fromMinor(-250n, 'EUR') }];

describe('export', () => {
  it('negative numbers and amounts stay numbers; text that starts a formula does not', async () => {
    const expected = "Name,Change,Total\r\n'-1+cmd|x,-5,-2.50\r\n";
    expect(toCsv(columns as never, rows)).toBe(expected);
    expect(await new Response(csvStream(columns as never, rows)).text()).toBe(expected);
  });

  it('a long XLSX export does not pile up listeners', async () => {
    const warnings: string[] = [];
    const listen = (w: Error) => { warnings.push(w.name); };
    process.on('warning', listen);
    await new Response(xlsxStream(columns as never, Array.from({ length: 8000 }, (_, n) => ({ name: 'a', n, total: null })))).arrayBuffer();
    await new Promise((r) => setTimeout(r, 10));
    process.off('warning', listen);
    expect(warnings).toEqual([]);
  });
});

describe('parseCsv', () => {
  it('quotes, line breaks in values, semicolons, a byte order mark', () => {
    expect(parseCsv('\ufeffa;b\r\n"x; ""y""";"two\nlines"\r\n\r\n1;\n')).toEqual([
      { line: 1, cells: ['a', 'b'] }, { line: 2, cells: ['x; "y"', 'two\nlines'] }, { line: 5, cells: ['1', ''] },
    ]);
  });
  it('says where a file is broken, and refuses one that is too long', () => {
    expect(() => parseCsv('a,b\n1,"open')).toThrow(/no closing quote \(line 2\)/);
    expect(() => parseCsv('a\n"x"y')).toThrow(/after a closing quote/);
    expect(() => parseCsv('a\n1\n2\n3', { maxRows: 2 })).toThrow(/More than 2 rows/);
  });
});

describe('importCsv', () => {
  const Product = defineSchema('product', { id: f.id(), name: f.string({ max: 10 }).label('Product name'), stock: f.int(), price: f.money('EUR'), sold: f.boolean().optional() });

  it('finds columns by name or label and reports problems by line', () => {
    const r = importCsv(Product, 'Product name,Stock,price,Sold,Notes\r\nLamp,3,19.90,yes,x\r\nA much too long name,x,1,no,\r\n,1,1,,\r\n"\'=odd",1,1,no,');
    expect(r.rows.map((x) => [x.line, x.value.name, x.value.stock, x.value.price.toDecimal(), x.value.sold])).toEqual([[2, 'Lamp', 3, '19.90', true], [5, '=odd', 1, '1.00', false]]);
    expect(r.errors).toEqual([
      { line: 3, errors: { name: 'Must be at most 10 characters', stock: 'Expected a number' } },
      { line: 4, errors: { name: 'Required' } },
    ]);
    expect(r.ignored).toEqual(['Notes']);
  });

  it('refuses files without a usable header', () => {
    expect(() => importCsv(Product, '')).toThrow(CsvError);
    expect(() => importCsv(Product, 'x,y\n1,2')).toThrow(/No column has the name of a field \(name, stock/);
    expect(() => importCsv(Product, 'name,Product name\n1,2')).toThrow(/Two columns/);
  });
});
