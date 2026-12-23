/** Reading CSV: files people export from a spreadsheet, checked against a schema. */
import { MAX_ARRAY_ITEMS, type AnySchema, type InferInput, type ValidationErrors } from './schema';

export class CsvError extends Error {
  constructor(message: string, readonly line: number) {
    super(`${message} (line ${line})`);
    this.name = 'CsvError';
  }
}

export interface CsvOptions {
  /** Default: the one of `,` `;` and tab that the first line has most of. */
  delimiter?: string;
  /** Refuse files with more rows (default 10 000). */
  maxRows?: number;
}

/** Rows of a CSV text (RFC 4180), each with the line it starts on. Empty lines are left out. */
export function parseCsv(text: string, options: CsvOptions = {}): Array<{ line: number; cells: string[] }> {
  const s = text.replace(/^\ufeff/, '');
  const firstLine = /^[^\r\n]*/.exec(s)?.[0].replace(/"[^"]*"/g, '') ?? '';
  const delimiter = options.delimiter ?? [',', ';', '\t'].map((d) => ({ d, n: firstLine.split(d).length })).sort((a, b) => b.n - a.n)[0].d;
  const maxRows = options.maxRows ?? 10_000;
  const rows: Array<{ line: number; cells: string[] }> = [];
  let i = 0;
  let line = 1;
  while (i < s.length) {
    const start = line;
    const cells: string[] = [];
    for (;;) {
      let cell = '';
      if (s[i] === '"') {
        for (i++; ; i++) {
          if (i >= s.length) throw new CsvError('A quoted value has no closing quote', start);
          if (s[i] === '"') {
            if (s[i + 1] !== '"') break;
            i++;
          } else if (s[i] === '\n') line++;
          cell += s[i];
        }
        i++;
        if (i < s.length && s[i] !== delimiter && s[i] !== '\n' && s[i] !== '\r') throw new CsvError('Text after a closing quote', line);
      } else {
        const from = i;
        while (i < s.length && s[i] !== delimiter && s[i] !== '\n' && s[i] !== '\r') i++;
        cell = s.slice(from, i);
      }
      cells.push(cell);
      if (s[i] !== delimiter) break;
      i++;
    }
    if (s[i] === '\r') i++;
    if (s[i] === '\n') i++;
    line++;
    if (cells.length === 1 && cells[0] === '') continue;
    if (rows.length > maxRows) throw new CsvError(`More than ${maxRows} rows`, start);
    rows.push({ line: start, cells });
  }
  return rows;
}

export interface CsvImport<T> {
  rows: Array<{ line: number; value: T }>;
  /** What is wrong, by line of the file, with the field names of the schema. */
  errors: Array<{ line: number; errors: ValidationErrors }>;
  /** Columns of the file that belong to no field. */
  ignored: string[];
}

/**
 * Checks a CSV file against a schema. The first row names the columns, by
 * field name or label. Nothing is written: show `errors`, and create the rows
 * in one `db.transaction` when there are none.
 */
export function importCsv<S extends AnySchema>(schema: S, text: string, options: CsvOptions & { maxErrors?: number } = {}): CsvImport<InferInput<S>> {
  const [head, ...body] = parseCsv(text, options);
  if (!head) throw new CsvError('The file is empty', 1);
  const norm = (name: string) => name.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  const names = new Map<string, string>();
  for (const f of schema.formFields()) names.set(norm(f.label), f.name).set(norm(f.name), f.name);
  const columns = head.cells.map((cell) => names.get(norm(cell)));
  const twice = columns.find((c, i) => c !== undefined && columns.indexOf(c) !== i);
  if (twice) throw new CsvError(`Two columns for "${twice}"`, head.line);
  if (columns.every((c) => c === undefined)) throw new CsvError(`No column has the name of a field (${[...new Set(names.values())].join(', ')})`, head.line);
  const out: CsvImport<InferInput<S>> = { rows: [], errors: [], ignored: head.cells.filter((_, i) => columns[i] === undefined) };
  const maxErrors = options.maxErrors ?? MAX_ARRAY_ITEMS;
  for (const { line, cells } of body) {
    if (out.errors.length >= maxErrors) break;
    if (cells.length > columns.length) {
      out.errors.push({ line, errors: { _: `${cells.length} values for ${columns.length} columns` } });
      continue;
    }
    const form = new URLSearchParams();
    // The quote in front of `=1+1` is what our own export adds against formulas.
    columns.forEach((name, i) => {
      if (name === undefined) return;
      const cell = (cells[i] ?? '').replace(/^'(?=[=+\-@\t\r])/, '');
      const yesNo = schema.fields[name].config.kind === 'boolean' ? { yes: 'true', no: 'false' }[cell.trim().toLowerCase()] : undefined;
      form.set(name, yesNo ?? cell);
    });
    const parsed = schema.parseForm(form);
    if (parsed.ok) out.rows.push({ line, value: parsed.value as InferInput<S> });
    else out.errors.push({ line, errors: parsed.errors });
  }
  return out;
}
