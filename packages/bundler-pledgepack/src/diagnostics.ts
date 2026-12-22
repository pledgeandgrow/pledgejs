/**
 * PledgeStack ↔ PledgePack contract v2, §4: build diagnostics.
 *
 * On any error-severity violation pledgepack exits with code 3 and writes
 * `.pledge/build-diagnostics.json`; on success it writes the file with any
 * warnings. pledgejs parses it, prints it in the CLI and shows it in the
 * devtools security panel (ROADMAP goals 42–45, 86, 89).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DIAGNOSTICS_SCHEMA_VERSION = 1;
/** CONTRACT-V3 §3: written by pledgepack >= 0.5.0 for a v2 policy (all v1 fields kept). */
export const DIAGNOSTICS_V2_SCHEMA_VERSION = 2;
export const DIAGNOSTICS_EXIT_CODE = 3;
export const DIAGNOSTICS_REL_PATH = '.pledge/build-diagnostics.json';

export const DIAGNOSTIC_CODES = {
  'PP-CAP-001': 'Module reaches an ungranted capability',
  'PP-SEC-001': 'A secret marker module is reachable from a client entry',
  'PP-SEC-002': 'Non-PUBLIC_ env var referenced from client code',
  'PP-BND-001': 'A server-only module is reachable from a client entry',
  'PP-BUD-001': 'Route JS exceeds its budget',
  'PP-CSP-001': 'Inline script emitted where inline_scripts: forbid',
  'PP-POL-001': 'Invalid build policy',
  'PP-SEC-003': 'A secret-looking token is in the emitted client output',
  'PP-INT-001': 'A package differs from its lockfile integrity',
  'PP-ENT-001': 'A build entry is malformed or its file is missing',
  'PP-BND-002': 'A client entry reaches a module that is only a server entry',
} as const;
export type DiagnosticCode = keyof typeof DIAGNOSTIC_CODES;

export interface BuildDiagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  module?: string;
  capability?: string;
  import_chain?: string[];
  route?: string;
  /** Diagnostics v2 (CONTRACT-V3 §3). */
  file?: string;
  line?: number;
  column?: number;
  frame?: string;
  docs?: string;
  package?: string;
  host?: string;
}

export interface DiagnosticsFile {
  schema_version: 1 | 2;
  diagnostics: BuildDiagnostic[];
}

/** How to fix each code, printed under the diagnostic. */
const HINTS: Record<string, string> = {
  'PP-CAP-001': 'grant it with `export const capabilities = [...]` in the route, or `capabilities.modules` / `capabilities.packages` in pledge.config.ts',
  'PP-SEC-001': 'secrets must stay on the server: import them only from server modules, actions or route handlers',
  'PP-SEC-002': 'only PUBLIC_* variables may be read from client code',
  'PP-BND-001': "the page runs in the browser too, so everything it imports is sent there. If it needs no script of its own, add `export const hydration = 'none'` to the page and put interactive parts in sprouts (*.sprout.tsx); otherwise move the import behind a server action or an API route",
  'PP-BUD-001': 'split the route into islands, lazy-load heavy widgets, or raise `jsBudgets` deliberately',
  'PP-CSP-001': 'move the inline script into a module file; inline scripts break the strict CSP',
  'PP-POL-001': 'this is a framework bug or a hand-edited .pledge/build-policy.json; delete it and rebuild',
  'PP-SEC-003': 'remove the key from client code and rotate it; read secrets on the server only',
  'PP-INT-001': 'reinstall from the lockfile (`pnpm install --frozen-lockfile`) and check the package for tampering',
  'PP-ENT-001': 'rebuild so pledgestack regenerates .pledge/gen/; a hand-edited policy entry points at a missing file',
  'PP-BND-002': 'call the server module through an action or API route instead of importing it in client code',
};

/**
 * Parses and validates a diagnostics document. Unknown codes are kept (a
 * newer pledgepack may add codes) but malformed entries are rejected.
 */
export function parseDiagnostics(raw: unknown): DiagnosticsFile {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('build diagnostics must be a JSON object');
  }
  const r = raw as Record<string, unknown>;
  if (r.schema_version !== DIAGNOSTICS_SCHEMA_VERSION && r.schema_version !== DIAGNOSTICS_V2_SCHEMA_VERSION) {
    throw new Error(`unsupported build diagnostics schema_version ${JSON.stringify(r.schema_version)}`);
  }
  if (!Array.isArray(r.diagnostics)) throw new Error('build diagnostics: "diagnostics" must be an array');
  const diagnostics: BuildDiagnostic[] = r.diagnostics.map((d, i) => {
    if (typeof d !== 'object' || d === null) throw new Error(`diagnostics[${i}] is not an object`);
    const e = d as Record<string, unknown>;
    if (typeof e.code !== 'string' || !/^PP-[A-Z]{3}-\d{3}$/.test(e.code)) throw new Error(`diagnostics[${i}].code is malformed`);
    if (e.severity !== 'error' && e.severity !== 'warning') throw new Error(`diagnostics[${i}].severity must be "error" or "warning"`);
    if (typeof e.message !== 'string') throw new Error(`diagnostics[${i}].message must be a string`);
    const out: BuildDiagnostic = { code: e.code, severity: e.severity, message: e.message };
    for (const k of ['module', 'capability', 'route', 'file', 'frame', 'docs', 'package', 'host'] as const) {
      if (e[k] !== undefined && e[k] !== null) {
        if (typeof e[k] !== 'string') throw new Error(`diagnostics[${i}].${k} must be a string`);
        out[k] = e[k] as string;
      }
    }
    for (const k of ['line', 'column'] as const) {
      if (e[k] !== undefined && e[k] !== null) {
        if (!Number.isInteger(e[k]) || (e[k] as number) < 0) throw new Error(`diagnostics[${i}].${k} must be a non-negative integer`);
        out[k] = e[k] as number;
      }
    }
    if (e.import_chain !== undefined && e.import_chain !== null) {
      if (!Array.isArray(e.import_chain) || !e.import_chain.every((s) => typeof s === 'string')) {
        throw new Error(`diagnostics[${i}].import_chain must be an array of strings`);
      }
      out.import_chain = e.import_chain as string[];
    }
    return out;
  });
  return { schema_version: r.schema_version as 1 | 2, diagnostics };
}

/** Reads `<root>/.pledge/build-diagnostics.json`; null when absent or unreadable. */
export function readDiagnostics(rootDir: string): DiagnosticsFile | null {
  const path = join(rootDir, DIAGNOSTICS_REL_PATH);
  if (!existsSync(path)) return null;
  try {
    return parseDiagnostics(JSON.parse(readFileSync(path, 'utf-8')));
  } catch (err) {
    return {
      schema_version: 1,
      diagnostics: [{
        code: 'PP-POL-001',
        severity: 'error',
        message: `could not read ${DIAGNOSTICS_REL_PATH}: ${err instanceof Error ? err.message : String(err)}`,
      }],
    };
  }
}

/** Strips terminal control sequences from text that came from the build graph. */
function clean(s: string): string {
  // eslint-disable-next-line no-control-regex -- diagnostics carry file names; never let them drive the terminal
  return s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/**
 * Renders diagnostics for the terminal: one block per diagnostic with code,
 * location, import chain and a fix hint. Errors first.
 */
export function formatDiagnostics(file: DiagnosticsFile, opts: { color?: boolean } = {}): string {
  const c = opts.color ?? false;
  const red = (s: string) => (c ? `\x1b[31m${s}\x1b[0m` : s);
  const yellow = (s: string) => (c ? `\x1b[33m${s}\x1b[0m` : s);
  const dim = (s: string) => (c ? `\x1b[2m${s}\x1b[0m` : s);
  const sorted = [...file.diagnostics].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  const lines: string[] = [];
  for (const d of sorted) {
    const tag = d.severity === 'error' ? red(`✖ ${d.code}`) : yellow(`⚠ ${d.code}`);
    lines.push(`  ${tag} ${clean(d.message)}`);
    const where = [d.route && `route ${clean(d.route)}`, d.module && `module ${clean(d.module)}`].filter(Boolean).join(', ');
    if (where) lines.push(dim(`      at ${where}`));
    if (d.file) lines.push(dim(`      in ${clean(d.file)}${d.line ? `:${d.line}${d.column ? `:${d.column}` : ''}` : ''}`));
    if (d.frame) for (const f of d.frame.split('\n')) lines.push(dim(`      ${clean(f)}`));
    if (d.import_chain?.length) lines.push(dim(`      via ${d.import_chain.map(clean).join(' → ')}`));
    const hint = HINTS[d.code];
    if (hint) lines.push(dim(`      fix: ${hint}`));
  }
  const errors = file.diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = file.diagnostics.length - errors;
  lines.push(`  ${errors} error(s), ${warnings} warning(s)`);
  return lines.join('\n');
}

/** Thrown when pledgepack exits with code 3. Carries the parsed diagnostics. */
export class PledgepackDiagnosticsError extends Error {
  readonly exitCode = DIAGNOSTICS_EXIT_CODE;
  constructor(readonly diagnostics: DiagnosticsFile) {
    const errors = diagnostics.diagnostics.filter((d) => d.severity === 'error');
    super(
      `PledgePack refused the build: ${errors.length} policy violation(s) ` +
        `(${[...new Set(errors.map((d) => d.code))].join(', ') || 'no diagnostics file'})`,
    );
    this.name = 'PledgepackDiagnosticsError';
  }
}
