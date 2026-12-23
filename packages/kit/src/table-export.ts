/**
 * Streaming DataTable export (ROADMAP-2 goal 131): CSV and XLSX written row
 * by row while the repository is paged, so a 100k-row export never holds
 * the whole table (or the whole file) in memory. Isomorphic except XLSX,
 * which deflates with `node:zlib`.
 */

import { createDeflateRaw, deflateRawSync } from 'node:zlib';
import { csvField, formatCell, type TableColumn, type TableState } from './data-table';
export { visibleColumns } from './data-table';
import type { Repository, Scope } from './tenancy';
import type { AnySchema } from './schema';
import { Money } from './money';
import { paginateAll } from './pagination';

/** Upper bound for a streamed export (rows). */
export const MAX_STREAM_EXPORT_ROWS = 1_000_000;

/**
 * Pages through the repository (sort, search and filters from the table
 * state) and yields rows until `maxRows`.
 */
export async function* exportRows<S extends AnySchema>(
  repo: Repository<S>,
  scope: Scope,
  state: Pick<TableState, 'sort' | 'dir' | 'q'>,
  opts: { searchFields?: string[]; filters?: Record<string, unknown>; maxRows?: number; pageSize?: number } = {},
): AsyncGenerator<Record<string, unknown>> {
  const max = Math.min(opts.maxRows ?? MAX_STREAM_EXPORT_ROWS, MAX_STREAM_EXPORT_ROWS);
  const pageSize = Math.min(opts.pageSize ?? 200, 200);
  let sent = 0;
  // Keyset paging (goal 138): constant cost per page at any depth, and no
  // skipped or repeated rows if rows are added during the export.
  for await (const row of paginateAll(repo, scope, {
    sort: state.sort, dir: state.dir, q: state.q || undefined, searchFields: opts.searchFields, filters: opts.filters, pageSize,
  })) {
    if (sent >= max) return;
    sent++;
    yield row as Record<string, unknown>;
  }
}


type RowSource = AsyncIterable<Record<string, unknown>> | Iterable<Record<string, unknown>>;

/** Pull-based stream: one batch of rows per read, so a slow client slows the query. */
function pullStream(produce: () => AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let it: AsyncGenerator<string> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      it ??= produce();
      const { value, done } = await it.next();
      if (done) controller.close();
      else controller.enqueue(enc.encode(value));
    },
    async cancel() {
      await it?.return(undefined);
    },
  });
}

async function* batches(rows: RowSource, line: (row: Record<string, unknown>) => string, size = 500): AsyncGenerator<string> {
  let buf = '';
  let n = 0;
  for await (const row of rows as AsyncIterable<Record<string, unknown>>) {
    buf += line(row);
    if (++n % size === 0) {
      yield buf;
      buf = '';
    }
  }
  if (buf) yield buf;
}

/** CSV (RFC 4180, CRLF, formula-injection safe) streamed from rows. */
export function csvStream(columns: readonly TableColumn[], rows: RowSource): ReadableStream<Uint8Array> {
  return pullStream(async function* () {
    yield `${columns.map((c) => csvField(c.label)).join(',')}\r\n`;
    yield* batches(rows, (row) => `${columns.map((c) => csvField(formatCell(row[c.key]), row[c.key])).join(',')}\r\n`);
  });
}

// ── XLSX: a minimal OOXML workbook in a streamed zip ───────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function xmlEscape(s: string): string {
  // Drop characters XML 1.0 cannot carry, escape the rest.
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/[<>&"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[ch]!);
}

function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function cellXml(ref: string, v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
  if (v instanceof Money) return `<c r="${ref}"><v>${v.toDecimal()}</v></c>`;
  // Text as inline strings: never a formula, whatever it starts with.
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(formatCell(v))}</t></is></c>`;
}

const STATIC_PARTS: Array<[string, string]> = [
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
  ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Export" sheetId="1" r:id="rId1"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
];

interface ZipEntry { name: Uint8Array; crc: number; size: number; csize: number; offset: number }

function u16(n: number): number[] { return [n & 0xff, (n >>> 8) & 0xff]; }
function u32(n: number): number[] { return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]; }

/**
 * XLSX streamed from rows: each part is a deflated zip entry; the sheet is
 * deflated in batches and written with a data descriptor, so rows go out as
 * they are read. Numbers and money are numeric cells, everything else is an
 * inline string (never a formula).
 */
export function xlsxStream(columns: readonly TableColumn[], rows: RowSource): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const entries: ZipEntry[] = [];
  let offset = 0;
  // Zip64 is not written: refuse rather than emit a corrupt file.
  const LIMIT = 0xffffffff - 1024 * 1024;

  function* whole(name: string, xml: string): Generator<Uint8Array> {
    const data = enc.encode(xml);
    const comp = deflateRawSync(data);
    const n = enc.encode(name);
    const e: ZipEntry = { name: n, crc: crc32(data), size: data.length, csize: comp.length, offset };
    entries.push(e);
    const header = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(8), ...u16(0), ...u16(0x21), ...u32(e.crc), ...u32(e.csize), ...u32(e.size), ...u16(n.length), ...u16(0), ...n]);
    offset += header.length + comp.length;
    yield header;
    yield comp;
  }

  async function* produce(): AsyncGenerator<Uint8Array> {
    for (const [name, xml] of STATIC_PARTS) yield* whole(name, xml);
    // Sheet: local header with the data-descriptor flag, then deflated batches.
    const name = enc.encode('xl/worksheets/sheet1.xml');
    const sheet: ZipEntry = { name, crc: 0, size: 0, csize: 0, offset };
    const header = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0808), ...u16(8), ...u16(0), ...u16(0x21), ...u32(0), ...u32(0), ...u32(0), ...u16(name.length), ...u16(0), ...name]);
    offset += header.length;
    yield header;
    const deflate = createDeflateRaw();
    const out: Buffer[] = [];
    deflate.on('data', (b: Buffer) => out.push(b));
    // One listener for the whole sheet: one per batch piles up.
    let failed: Error | undefined;
    let fail: (e: Error) => void = () => {};
    deflate.on('error', (e: Error) => { failed = e; fail(e); });
    const feed = async (xml: string, final = false) => {
      const data = enc.encode(xml);
      sheet.crc = crc32(data, sheet.crc);
      sheet.size += data.length;
      if (sheet.size > LIMIT) throw new Error('XLSX export is larger than 4 GB; export CSV instead');
      if (failed) throw failed;
      await new Promise<void>((resolve, reject) => {
        fail = reject;
        if (final) {
          deflate.once('end', () => resolve());
          deflate.end(data);
        } else {
          deflate.write(data, () => deflate.flush(() => resolve()));
        }
      });
      const chunk = Buffer.concat(out.splice(0));
      sheet.csize += chunk.length;
      return new Uint8Array(chunk);
    };
    const head = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`
      + `<row r="1">${columns.map((c, i) => cellXml(`${colName(i)}1`, c.label)).join('')}</row>`;
    yield await feed(head);
    let r = 1;
    let buf = '';
    for await (const row of rows as AsyncIterable<Record<string, unknown>>) {
      r++;
      buf += `<row r="${r}">${columns.map((c, i) => cellXml(`${colName(i)}${r}`, row[c.key])).join('')}</row>`;
      if (r % 500 === 0) {
        yield await feed(buf);
        buf = '';
      }
    }
    yield await feed(`${buf}</sheetData></worksheet>`, true);
    const descriptor = new Uint8Array([...u32(0x08074b50), ...u32(sheet.crc), ...u32(sheet.csize), ...u32(sheet.size)]);
    offset += sheet.csize + descriptor.length;
    yield descriptor;
    entries.push(sheet);
    // Central directory.
    const cdStart = offset;
    let cdSize = 0;
    for (const e of entries) {
      const flags = e === sheet ? 0x0808 : 0x0800;
      const rec = new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(flags), ...u16(8), ...u16(0), ...u16(0x21), ...u32(e.crc), ...u32(e.csize), ...u32(e.size), ...u16(e.name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(e.offset), ...e.name]);
      cdSize += rec.length;
      yield rec;
    }
    yield new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(cdSize), ...u32(cdStart), ...u16(0)]);
  }

  let it: AsyncGenerator<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      it ??= produce();
      try {
        const { value, done } = await it.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await it?.return(undefined);
    },
  });
}

const TYPES = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

/** A streamed download response for `format=csv|xlsx`. */
export function exportResponse(format: 'csv' | 'xlsx', columns: readonly TableColumn[], rows: RowSource, filename: string): Response {
  const base = filename.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.(csv|xlsx)$/i, '').slice(0, 100) || 'export';
  const body = format === 'xlsx' ? xlsxStream(columns, rows) : csvStream(columns, rows);
  return new Response(body, {
    headers: {
      'content-type': TYPES[format],
      'content-disposition': `attachment; filename="${base}.${format}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
