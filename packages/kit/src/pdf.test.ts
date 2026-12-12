import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Money } from './money';
import { PdfDocument, fitText, formatAmount, pdfResponse, renderInvoicePdf, renderReportPdf, textWidth, winAnsi, type InvoiceInput } from './pdf';

const GOLDEN = fileURLToPath(new URL('./__golden__/invoice-2026-0042.pdf', import.meta.url));
const eur = (s: string) => Money.of(s, 'EUR');

const INVOICE: InvoiceInput = {
  number: '2026-0042',
  issueDate: '2026-12-12',
  dueDate: '2027-01-11',
  seller: { name: 'Acme Tools GmbH', address: ['Hauptstraße 1', '10115 Berlin, Germany'], taxId: 'DE123456789', email: 'billing@acme.example' },
  buyer: { name: 'Globex (Europe) SARL', address: ['12 rue de la Paix', '75002 Paris, France'], taxId: 'FR40303265045' },
  currency: 'EUR',
  lines: [
    { description: 'Annual licence — Team plan', unitPrice: eur('1200.00'), quantity: 1, taxRate: '0.19' },
    { description: 'Extra seats', unitPrice: eur('9.99'), quantity: 7, taxRate: '0.19' },
    { description: 'Onboarding workshop (½ day)', unitPrice: eur('450.00'), quantity: 1, taxRate: '0.07', discount: eur('50.00') },
  ],
  notes: ['Payment within 30 days. IBAN DE00 0000 0000 0000 0000 00.', 'Thank you for your business.'],
};

/** Parses the xref table and checks every offset points at its object. */
function checkStructure(bytes: Uint8Array): { objects: number; text: string } {
  const text = Buffer.from(bytes).toString('latin1');
  expect(text.startsWith('%PDF-1.4\n')).toBe(true);
  expect(text.endsWith('%%EOF\n')).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  expect(text.slice(startxref, startxref + 4)).toBe('xref');
  const [, count] = /^xref\n0 (\d+)\n/.exec(text.slice(startxref))!;
  const entries = text.slice(startxref).split('\n').slice(3, 2 + Number(count));
  entries.forEach((e, i) => {
    const offset = Number(e.slice(0, 10));
    expect(text.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
  });
  for (const m of text.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = m.index! + m[0].length;
    expect(text.slice(start + Number(m[1]), start + Number(m[1]) + 10)).toBe('\nendstream');
  }
  return { objects: Number(count) - 1, text };
}

describe('invoices and PDFs (ROADMAP-2 goal 177)', () => {
  it('golden file: the invoice PDF is byte-identical to the reviewed one', () => {
    const { bytes, totals } = renderInvoicePdf(INVOICE);
    if (process.env.UPDATE_GOLDEN === '1' || !existsSync(GOLDEN)) writeFileSync(GOLDEN, bytes);
    expect(Buffer.from(bytes).equals(readFileSync(GOLDEN))).toBe(true);
    // The printed totals are computeTax's: lines add up, net + tax = gross.
    expect(totals.net.toDecimal()).toBe('1669.93');
    expect(totals.byRate.map((r) => [r.rate, r.tax.toDecimal()])).toEqual([['0.07', '28.00'], ['0.19', '241.29']]);
    expect(totals.gross.toDecimal()).toBe('1939.22');
    const { text } = checkStructure(bytes);
    for (const s of ['(INVOICE)', '(No. 2026-0042)', '(Total due)', '(1,939.22 EUR)', '(1,669.93 EUR)', '(Tax 19% on 1,269.93 EUR)', '(241.29 EUR)', '(Tax 7% on 400.00 EUR)', '(Globex \\(Europe\\) SARL)']) {
      expect(text, s).toContain(s);
    }
    // WinAnsi: "ß" is \337, the em dash \227, "½" \275.
    expect(text).toContain('(Hauptstra\\337e 1)');
    expect(text).toContain('(Annual licence \\227 Team plan)');
    expect(text).toContain('(Onboarding workshop \\(\\275 day\\))');
    // Deterministic: no timestamp, same bytes every time.
    expect(text).not.toContain('CreationDate');
    expect(Buffer.from(renderInvoicePdf(INVOICE).bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  it('reports span pages with the header repeated and page numbers', () => {
    const rows = Array.from({ length: 120 }, (_, i) => [`Order ${i + 1}`, `Customer with a rather long name number ${i + 1} that will not fit in its column at all`, formatAmount(Money.fromMinor(i * 1234, 'EUR'))]);
    const bytes = renderReportPdf({
      title: 'Orders report', subtitle: ['December 2026'],
      columns: [{ label: 'Order', width: 80 }, { label: 'Customer', width: 260 }, { label: 'Total', width: 120, align: 'right' }], rows,
      meta: { createdAt: new Date(Date.UTC(2026, 11, 12, 10, 0, 0)) },
    });
    const { text } = checkStructure(bytes);
    const pages = Number(/\/Count (\d+)/.exec(text)![1]);
    expect(pages).toBeGreaterThan(2);
    expect(text.split('(Customer)').length - 1).toBe(pages);
    expect(text).toContain(`(Page ${pages} of ${pages})`);
    expect(text).toContain('/CreationDate (D:20261212100000Z)');
    expect(text).toContain('\\205)'); // the ellipsis of a cut cell
  });

  it('measures text, escapes strings and replaces characters outside WinAnsi', () => {
    expect(textWidth('Hello', 10)).toBeCloseTo(22.78, 2);
    expect(textWidth('Hello', 10, 'bold')).toBeGreaterThan(textWidth('Hello', 10));
    expect(winAnsi('€ ✓ é\t')).toEqual([0x80, 0x20, 0x3f, 0x20, 0xe9, 0x20]);
    expect(fitText('short', 100, 10)).toBe('short');
    expect(textWidth(fitText('a very long cell value', 40, 10), 10)).toBeLessThanOrEqual(40);
    expect(formatAmount(Money.of('-1234567.5', 'EUR'), { decimal: ',', group: '.' })).toBe('-1.234.567,50 EUR');
    expect(formatAmount(Money.of('1000', 'JPY'))).toBe('1,000 JPY');
    const doc = new PdfDocument();
    doc.addPage().text(10, 10, 'x', { color: [1, 0, 0], align: 'center' }).rect(0, 0, 10, 10, [0, 0, 0]).line(0, 0, 1, 1);
    expect(checkStructure(doc.toBytes()).objects).toBe(7);
    expect(checkStructure(new PdfDocument().toBytes()).objects).toBe(7);
    expect(() => renderInvoicePdf({ ...INVOICE, number: '../etc' + 'x'.repeat(70) })).toThrow(/invoice number/);
  });

  it('serves PDFs as attachments that cannot be sniffed or cached', async () => {
    const res = pdfResponse(new Uint8Array([37, 80, 68, 70]), 'invoice 2026/0042".pdf');
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="invoice_2026_0042_.pdf"');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
  });
});
