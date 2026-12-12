/**
 * Server-side PDF generation for invoices and reports (ROADMAP-2 goal 177).
 *
 * A small, dependency-free PDF 1.4 writer: text in the standard Helvetica
 * fonts (no font files to ship or fetch), lines, filled rectangles and
 * tables that break across pages. Output is deterministic: the same input
 * gives the same bytes (no timestamps unless you pass one; the file ID is a
 * hash of the content), so invoices can be golden-file tested and archived
 * with a checksum.
 *
 * Text uses WinAnsi encoding (Latin-1 plus €, curly quotes, dashes);
 * characters outside it are replaced with "?". Content streams are not
 * compressed, so a PDF stays inspectable in tests.
 */

import { createHash } from 'node:crypto';
import { Money } from './money';
import { computeTax, type TaxLineInput, type TaxOptions, type TaxTotals } from './tax';

export type PdfFont = 'regular' | 'bold';

// Helvetica and Helvetica-Bold advance widths (1/1000 em) for ASCII 32–126, from the Adobe AFM files.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
  556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889,
  611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** WinAnsi (cp1252) bytes 0x80–0x9F that differ from Latin-1. */
const CP1252: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c,
  'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b,
  'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

/** Text as WinAnsi bytes; unsupported characters become "?". */
export function winAnsi(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x20 && cp <= 0x7e) out.push(cp);
    else if (cp >= 0xa0 && cp <= 0xff) out.push(cp);
    else if (CP1252[ch] !== undefined) out.push(CP1252[ch]);
    else if (cp === 0x09) out.push(0x20);
    else out.push(0x3f);
  }
  return out;
}

const LATIN1_BASE = 'AAAAAAACEEEEIIIIDNOOOOOxOUUUUYPsaaaaaaaceeeeiiiidnooooo/ouuuuypy';

function byteWidth(b: number, font: PdfFont): number {
  const table = font === 'bold' ? HELVETICA_BOLD : HELVETICA;
  if (b >= 0x20 && b <= 0x7e) return table[b - 0x20];
  if (b === 0x80) return 556;
  if (b >= 0xc0) {
    const base = LATIN1_BASE.charCodeAt(b - 0xc0);
    return table[base - 0x20];
  }
  return 556;
}

/** Width of `text` in points at `size`. */
export function textWidth(text: string, size: number, font: PdfFont = 'regular'): number {
  return (winAnsi(text).reduce((w, b) => w + byteWidth(b, font), 0) * size) / 1000;
}

function pdfString(text: string): string {
  let s = '(';
  for (const b of winAnsi(text)) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) s += `\\${String.fromCharCode(b)}`;
    else if (b < 0x80) s += String.fromCharCode(b);
    else s += `\\${b.toString(8).padStart(3, '0')}`;
  }
  return `${s})`;
}

const num = (n: number) => (Math.round(n * 100) / 100).toString();

/** One page's drawing commands. Coordinates are points from the top-left. */
export class PdfPage {
  readonly ops: string[] = [];
  constructor(readonly width: number, readonly height: number) {}

  text(x: number, y: number, text: string, opts: { size?: number; font?: PdfFont; align?: 'left' | 'right' | 'center'; color?: [number, number, number] } = {}): this {
    const size = opts.size ?? 10;
    const w = textWidth(text, size, opts.font);
    const left = opts.align === 'right' ? x - w : opts.align === 'center' ? x - w / 2 : x;
    const color = opts.color ? `${opts.color.map((c) => num(c)).join(' ')} rg ` : '';
    this.ops.push(`BT ${color}/${opts.font === 'bold' ? 'F2' : 'F1'} ${num(size)} Tf ${num(left)} ${num(this.height - y)} Td ${pdfString(text)} Tj ET${color ? ' 0 0 0 rg' : ''}`);
    return this;
  }

  line(x1: number, y1: number, x2: number, y2: number, width = 0.5): this {
    this.ops.push(`${num(width)} w ${num(x1)} ${num(this.height - y1)} m ${num(x2)} ${num(this.height - y2)} l S`);
    return this;
  }

  rect(x: number, y: number, w: number, h: number, fill: [number, number, number]): this {
    this.ops.push(`${fill.map((c) => num(c)).join(' ')} rg ${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re f 0 0 0 rg`);
    return this;
  }
}

export interface PdfMeta {
  title?: string;
  author?: string;
  subject?: string;
  /** Only written when given (keeps output deterministic). */
  createdAt?: Date;
}

export class PdfDocument {
  readonly pages: PdfPage[] = [];
  constructor(readonly meta: PdfMeta = {}, readonly size: { width: number; height: number } = { width: 595.28, height: 841.89 }) {}

  addPage(): PdfPage {
    const p = new PdfPage(this.size.width, this.size.height);
    this.pages.push(p);
    return p;
  }

  /** Serialises the document to PDF bytes. */
  toBytes(): Uint8Array {
    if (this.pages.length === 0) this.addPage();
    const objects: string[] = [];
    const add = (body: string) => objects.push(body);
    const pageIds = this.pages.map((_, i) => 5 + i * 2);
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${this.pages.length} >>`);
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    for (const [i, page] of this.pages.entries()) {
      const stream = page.ops.join('\n');
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`);
      add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    }
    const info: string[] = ['/Producer (PledgeStack)'];
    if (this.meta.title) info.push(`/Title ${pdfString(this.meta.title)}`);
    if (this.meta.author) info.push(`/Author ${pdfString(this.meta.author)}`);
    if (this.meta.subject) info.push(`/Subject ${pdfString(this.meta.subject)}`);
    if (this.meta.createdAt) {
      const d = this.meta.createdAt.toISOString().replace(/[-:T]/g, '').slice(0, 14);
      info.push(`/CreationDate (D:${d}Z)`);
    }
    add(`<< ${info.join(' ')} >>`);
    const infoId = objects.length;

    let out = '%PDF-1.4\n%âãÏÓ\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    const id = createHash('sha256').update(out, 'latin1').digest('hex').slice(0, 32);
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoId} 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`;
    return new Uint8Array(Buffer.from(out, 'latin1'));
  }
}

/** A download response for PDF bytes (attachment, no sniffing, not cached). */
export function pdfResponse(bytes: Uint8Array, filename: string): Response {
  const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'document.pdf';
  return new Response(bytes as unknown as BodyInit, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${safe}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}

// ── Tables (reports) ───────────────────────────────────────────────────────

export interface PdfColumn {
  label: string;
  /** Width in points. */
  width: number;
  align?: 'left' | 'right';
}

/** Cuts `text` to fit `width`, ending with "…". */
export function fitText(text: string, width: number, size: number, font: PdfFont = 'regular'): string {
  if (textWidth(text, size, font) <= width) return text;
  let t = text;
  while (t.length > 0 && textWidth(`${t}…`, size, font) > width) t = t.slice(0, -1);
  return `${t}…`;
}

const MARGIN = 50;

/**
 * Draws a table starting at `y`, adding pages (with the header repeated)
 * when it reaches the bottom margin. Returns the page and y after the table.
 */
export function drawTable(doc: PdfDocument, page: PdfPage, y: number, columns: readonly PdfColumn[], rows: readonly string[][], opts: { size?: number; rowHeight?: number } = {}): { page: PdfPage; y: number } {
  const size = opts.size ?? 9;
  const rowH = opts.rowHeight ?? 16;
  const totalW = columns.reduce((w, c) => w + c.width, 0);
  const header = (p: PdfPage, top: number) => {
    p.rect(MARGIN, top - 11, totalW, rowH, [0.93, 0.93, 0.93]);
    let x = MARGIN;
    for (const c of columns) {
      p.text(c.align === 'right' ? x + c.width - 4 : x + 4, top, c.label, { size, font: 'bold', align: c.align === 'right' ? 'right' : 'left' });
      x += c.width;
    }
    return top + rowH;
  };
  let p = page;
  let cy = header(p, y);
  for (const row of rows) {
    if (cy > p.height - MARGIN - rowH) {
      p = doc.addPage();
      cy = header(p, MARGIN + 10);
    }
    let x = MARGIN;
    columns.forEach((c, i) => {
      const cell = fitText(row[i] ?? '', c.width - 8, size);
      p.text(c.align === 'right' ? x + c.width - 4 : x + 4, cy, cell, { size, align: c.align === 'right' ? 'right' : 'left' });
      x += c.width;
    });
    p.line(MARGIN, cy + 5, MARGIN + totalW, cy + 5, 0.25);
    cy += rowH;
  }
  return { page: p, y: cy };
}

/** A report: title, optional subtitle lines, and a table that spans pages. */
export function renderReportPdf(report: { title: string; subtitle?: string[]; columns: PdfColumn[]; rows: string[][]; meta?: PdfMeta }): Uint8Array {
  const doc = new PdfDocument({ title: report.title, ...report.meta });
  const page = doc.addPage();
  page.text(MARGIN, 70, report.title, { size: 18, font: 'bold' });
  let y = 92;
  for (const line of report.subtitle ?? []) { page.text(MARGIN, y, line, { size: 10 }); y += 14; }
  drawTable(doc, page, y + 16, report.columns, report.rows);
  doc.pages.forEach((p, i) => p.text(p.width - MARGIN, p.height - 30, `Page ${i + 1} of ${doc.pages.length}`, { size: 8, align: 'right' }));
  return doc.toBytes();
}

// ── Invoices ───────────────────────────────────────────────────────────────

export interface InvoiceParty {
  name: string;
  address?: string[];
  taxId?: string;
  email?: string;
}

export interface InvoiceLine extends TaxLineInput {
  description: string;
}

export interface InvoiceInput {
  number: string;
  /** ISO dates (YYYY-MM-DD) as printed. */
  issueDate: string;
  dueDate?: string;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  currency: string;
  lines: InvoiceLine[];
  tax?: TaxOptions;
  notes?: string[];
  /** Decimal and group separators for amounts (default "." and ","). */
  separators?: { decimal: string; group: string };
}

/** Formats Money without Intl, so the PDF bytes do not depend on the ICU version. */
export function formatAmount(m: Money, sep: { decimal: string; group: string } = { decimal: '.', group: ',' }): string {
  const [int, frac] = m.toDecimal().replace('-', '').split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, sep.group);
  return `${m.isNegative() ? '-' : ''}${grouped}${frac ? sep.decimal + frac : ''} ${m.currency}`;
}

function formatRate(rate: string): string {
  const [i, f = ''] = rate.split('.');
  const pct = BigInt(i + f.padEnd(2, '0').slice(0, 2)).toString();
  const rest = f.length > 2 ? `.${f.slice(2).replace(/0+$/, '')}` : '';
  return `${pct}${rest === '.' ? '' : rest}%`;
}

/** Renders an invoice; totals come from `computeTax` (net + tax = gross, lines add up). */
export function renderInvoicePdf(invoice: InvoiceInput, meta: PdfMeta = {}): { bytes: Uint8Array; totals: TaxTotals } {
  if (!/^[A-Za-z0-9._/-]{1,64}$/.test(invoice.number)) throw new Error('invoice number must be 1–64 characters of A–Z, 0–9, . _ / -');
  const totals = computeTax(invoice.lines, invoice.currency, invoice.tax);
  const amount = (m: Money) => formatAmount(m, invoice.separators);
  const doc = new PdfDocument({ title: `Invoice ${invoice.number}`, author: invoice.seller.name, ...meta });
  const page = doc.addPage();
  const right = page.width - MARGIN;

  page.text(MARGIN, 70, invoice.seller.name, { size: 16, font: 'bold' });
  let y = 88;
  for (const l of [...(invoice.seller.address ?? []), ...(invoice.seller.taxId ? [`VAT ${invoice.seller.taxId}`] : []), ...(invoice.seller.email ? [invoice.seller.email] : [])]) {
    page.text(MARGIN, y, l, { size: 9 });
    y += 12;
  }
  page.text(right, 70, 'INVOICE', { size: 20, font: 'bold', align: 'right' });
  page.text(right, 90, `No. ${invoice.number}`, { size: 10, align: 'right' });
  page.text(right, 104, `Issued ${invoice.issueDate}`, { size: 10, align: 'right' });
  if (invoice.dueDate) page.text(right, 118, `Due ${invoice.dueDate}`, { size: 10, align: 'right' });

  y = Math.max(y, 130) + 20;
  page.text(MARGIN, y, 'Bill to', { size: 9, font: 'bold' });
  y += 14;
  for (const l of [invoice.buyer.name, ...(invoice.buyer.address ?? []), ...(invoice.buyer.taxId ? [`VAT ${invoice.buyer.taxId}`] : [])]) {
    page.text(MARGIN, y, l, { size: 10 });
    y += 13;
  }

  const columns: PdfColumn[] = [
    { label: 'Description', width: 200 },
    { label: 'Qty', width: 40, align: 'right' },
    { label: 'Unit price', width: 85, align: 'right' },
    { label: 'Tax', width: 45, align: 'right' },
    { label: 'Amount', width: 125, align: 'right' },
  ];
  const rows = invoice.lines.map((l, i) => [
    l.description, String(l.quantity), amount(l.unitPrice), formatRate(l.taxRate),
    amount(invoice.tax?.pricesIncludeTax ? totals.lines[i].gross : totals.lines[i].net),
  ]);
  const after = drawTable(doc, page, y + 20, columns, rows);
  let p = after.page;
  let ty = after.y + 10;
  if (ty > p.height - 160) { p = doc.addPage(); ty = 80; }
  const labelX = right - 130;
  const row = (label: string, value: string, bold = false) => {
    p.text(labelX, ty, label, { size: 10, font: bold ? 'bold' : 'regular', align: 'right' });
    p.text(right - 4, ty, value, { size: 10, font: bold ? 'bold' : 'regular', align: 'right' });
    ty += 15;
  };
  row('Subtotal', amount(totals.net));
  for (const r of totals.byRate) row(`Tax ${formatRate(r.rate)} on ${amount(r.net)}`, amount(r.tax));
  p.line(labelX - 120, ty - 9, right, ty - 9, 0.75);
  row('Total due', amount(totals.gross), true);
  ty += 10;
  for (const n of invoice.notes ?? []) { p.text(MARGIN, ty, n, { size: 9 }); ty += 12; }
  doc.pages.forEach((pg, i) => pg.text(pg.width - MARGIN, pg.height - 30, `Invoice ${invoice.number} · page ${i + 1} of ${doc.pages.length}`, { size: 8, align: 'right' }));
  return { bytes: doc.toBytes(), totals };
}
