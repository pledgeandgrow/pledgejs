/**
 * PII flow report (ROADMAP-2 goal 164) — part of `pledge qualify`.
 *
 * Finds every kit schema field marked `.pii()` in an app and lists where
 * that data can flow: logs, analytics / third parties, exports, the audit
 * log, email, and outbound requests. The analysis is static and
 * conservative (it reports where a field *can* go, not where it did):
 *
 * 1. `defineSchema('table', { field: f.…().pii(), … })` declarations give
 *    the PII fields of each schema constant.
 * 2. A module "carries" a schema when it defines or imports it, or imports
 *    a binding whose declaration mentions a carried binding (e.g.
 *    `export const orders = createRepository(Order)`), followed across the
 *    app's local imports until nothing changes.
 * 3. In a module that carries a schema, each sink call is a flow for every
 *    PII field of that schema, with the protection the framework applies
 *    on that path.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export type PiiSink = 'logs' | 'analytics' | 'exports' | 'audit' | 'email' | 'network';

export interface PiiField {
  /** `table.field` */
  field: string;
  schema: string;
  table: string;
  file: string;
}

export interface PiiFlow {
  field: string;
  sink: PiiSink;
  /** The call that sends the data there. */
  via: string;
  file: string;
  line: number;
  /** What the framework does to marked values on this path. */
  protection: string;
}

export interface PiiFlowReport {
  app: string;
  fields: PiiField[];
  flows: PiiFlow[];
}

interface SinkRule {
  sink: PiiSink;
  re: RegExp;
  protection: string;
}

/** Sink calls, most specific first. `via` is the matched call text. */
const SINK_RULES: SinkRule[] = [
  { sink: 'logs', re: /\bconsole\.(?:log|info|warn|error|debug|trace)\s*\(/g, protection: 'not redacted: console.* bypasses the framework logger (only free-text scrubbing of emails/tokens/IPs applies to framework logs)' },
  { sink: 'logs', re: /\blogger\.(?:trace|debug|info|warn|error|fatal)\s*\(/g, protection: 'redacted: the framework logger prints [PII] for pii() values and scrubs emails, tokens and IPs' },
  { sink: 'analytics', re: /\bcreateThirdPartySender\s*\(/g, protection: 'consent-gated: refused (or redacted) without consent for the sender\'s category' },
  { sink: 'analytics', re: /\b(?:sendBeacon|gtag|trackPageview|analytics\.(?:track|identify|page))\s*\(/g, protection: 'not checked: call it through createThirdPartySender to require consent' },
  { sink: 'exports', re: /\b(?:csvResponse|toCsv|exportRows|exportResponse|csvStream|xlsxStream)\s*\(/g, protection: 'included in clear: exports carry the values (restrict with permissions)' },
  { sink: 'exports', re: /\bschemaDataCollector\s*\(/g, protection: 'included in clear for the data subject (GDPR access/deletion)' },
  { sink: 'audit', re: /\baudit\s*:\s*\{|\bauditLog\.record\s*\(|\bauditDiff\s*\(/g, protection: 'redacted: the audit log stores [PII] for pii() values' },
  { sink: 'email', re: /\bmailer\.(?:email|send)\s*\(|\bsendMail\s*\(/g, protection: 'sent in clear to the recipient' },
  { sink: 'network', re: /\bfetch\s*\(/g, protection: 'not checked: outbound requests go through the egress allowlist only' },
];

const SOURCE_EXT = /\.(?:tsx?|jsx?|mjs|mts)$/;

export function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SOURCE_EXT.test(name) && !/\.(?:test|spec)\.|\.d\.ts$/.test(name)) out.push(full);
  }
  return out;
}

/** Matching `}` / `)` for the bracket at `open` (strings and comments are not special-cased beyond quotes). */
export function matchBracket(src: string, open: number): number {
  const pairs: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    }
  }
  return src.length - 1;
}

/** Top-level `key: value` entries of an object literal body. */
export function objectEntries(body: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  const push = (end: number) => {
    const part = body.slice(start, end);
    const m = /^\s*(?:['"]?)([A-Za-z_$][\w$]*)(?:['"]?)\s*:([\s\S]*)$/.exec(part);
    if (m) out.push([m[1], m[2]]);
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('{([' .includes(c)) depth++;
    else if ('})]'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      push(i);
      start = i + 1;
    }
  }
  push(body.length);
  return out;
}

interface SchemaDecl {
  name: string;
  table: string;
  piiFields: string[];
}

/** `const X = defineSchema('table', { … })` declarations with `.pii()` fields. */
export function findPiiSchemas(src: string): SchemaDecl[] {
  const out: SchemaDecl[] = [];
  const re = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*defineSchema\s*\(\s*(['"`])([^'"`]+)\2\s*,\s*\{/g;
  for (const m of src.matchAll(re)) {
    const open = m.index! + m[0].length - 1;
    const body = src.slice(open + 1, matchBracket(src, open));
    const piiFields = objectEntries(body).filter(([, v]) => /\.pii\s*\(\s*\)/.test(v)).map(([k]) => k);
    if (piiFields.length) out.push({ name: m[1], table: m[3], piiFields });
  }
  return out;
}

interface ModuleInfo {
  file: string;
  src: string;
  /** local name → { module file, imported name } */
  imports: Map<string, { from: string; name: string }>;
  /** exported or top-level binding → its declaration text */
  decls: Map<string, string>;
}

function resolveLocal(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  for (const cand of [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts'].map((e) => base + e), ...['index.ts', 'index.tsx', 'index.js'].map((i) => join(base, i))]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

function parseModule(file: string): ModuleInfo {
  const src = readFileSync(file, 'utf8');
  const imports = new Map<string, { from: string; name: string }>();
  for (const m of src.matchAll(/\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+(['"])([^'"]+)\2/g)) {
    const target = resolveLocal(file, m[3]);
    if (!target) continue;
    const clause = m[1];
    const named = /\{([\s\S]*)\}/.exec(clause);
    if (named) {
      for (const part of named[1].split(',')) {
        const p = part.trim().replace(/^type\s+/, '');
        if (!p) continue;
        const [orig, local] = p.split(/\s+as\s+/).map((x) => x.trim());
        imports.set(local ?? orig, { from: target, name: orig });
      }
    }
    const def = /^([A-Za-z_$][\w$]*)/.exec(clause.trim());
    if (def && !clause.trim().startsWith('{')) imports.set(def[1], { from: target, name: 'default' });
    const ns = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause);
    if (ns) imports.set(ns[1], { from: target, name: '*' });
  }
  const decls = new Map<string, string>();
  for (const m of src.matchAll(/^(?:export\s+)?(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    // The declaration runs to the next top-level declaration.
    const rest = src.slice(m.index!);
    const next = rest.slice(1).search(/\n(?:export\s+)?(?:async\s+)?(?:const|let|var|function|class|type|interface)\s/);
    decls.set(m[1], next === -1 ? rest : rest.slice(0, next + 1));
  }
  return { file, src, imports, decls };
}

const mentions = (text: string, name: string) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);

/** Builds the PII flow report for one app directory (usually `<root>/app`). */
export function piiFlowReport(appDir: string, label = appDir): PiiFlowReport {
  const files = existsSync(appDir) ? walk(appDir) : [];
  const modules = new Map(files.map((f) => [f, parseModule(f)]));
  const schemas = new Map<string, SchemaDecl & { file: string }>(); // key: file#name
  const fields: PiiField[] = [];
  for (const mod of modules.values()) {
    for (const s of findPiiSchemas(mod.src)) {
      schemas.set(`${mod.file}#${s.name}`, { ...s, file: mod.file });
      for (const f of s.piiFields) fields.push({ field: `${s.table}.${f}`, schema: s.name, table: s.table, file: relative(appDir, mod.file).replace(/\\/g, '/') });
    }
  }

  // carried: file → binding → set of schema keys it carries
  const carried = new Map<string, Map<string, Set<string>>>();
  const add = (file: string, binding: string, keys: Iterable<string>): boolean => {
    let byName = carried.get(file);
    if (!byName) carried.set(file, (byName = new Map()));
    let set = byName.get(binding);
    if (!set) byName.set(binding, (set = new Set()));
    const before = set.size;
    for (const k of keys) set.add(k);
    return set.size !== before;
  };
  for (const key of schemas.keys()) {
    const [file, name] = key.split('#');
    add(file, name, [key]);
  }
  for (let changed = true, rounds = 0; changed && rounds < 50; rounds++) {
    changed = false;
    for (const mod of modules.values()) {
      // Imports of carried bindings.
      for (const [local, imp] of mod.imports) {
        const src = carried.get(imp.from);
        if (!src) continue;
        const keys = imp.name === '*' ? [...src.values()].flatMap((s) => [...s]) : [...(src.get(imp.name) ?? [])];
        if (keys.length && add(mod.file, local, keys)) changed = true;
      }
      // Declarations that mention a carried binding carry it too.
      const mine = carried.get(mod.file);
      if (!mine) continue;
      for (const [name, text] of mod.decls) {
        for (const [binding, keys] of [...mine]) {
          if (binding !== name && keys.size && mentions(text, binding) && add(mod.file, name, keys)) changed = true;
        }
      }
    }
  }

  const flows: PiiFlow[] = [];
  const seen = new Set<string>();
  for (const mod of modules.values()) {
    const mine = carried.get(mod.file);
    if (!mine) continue;
    const keys = new Set([...mine.values()].flatMap((s) => [...s]));
    if (!keys.size) continue;
    const rel = relative(appDir, mod.file).replace(/\\/g, '/');
    for (const rule of SINK_RULES) {
      for (const m of mod.src.matchAll(rule.re)) {
        const line = mod.src.slice(0, m.index).split('\n').length;
        const via = m[0].replace(/\s*[({]$/, '').replace(/\s+/g, '').replace(/:$/, '');
        for (const key of keys) {
          const s = schemas.get(key)!;
          for (const f of s.piiFields) {
            const field = `${s.table}.${f}`;
            const id = `${field}|${rule.sink}|${rel}|${line}`;
            if (seen.has(id)) continue;
            seen.add(id);
            flows.push({ field, sink: rule.sink, via, file: rel, line, protection: rule.protection });
          }
        }
      }
    }
  }
  flows.sort((a, b) => a.field.localeCompare(b.field) || a.sink.localeCompare(b.sink) || a.file.localeCompare(b.file) || a.line - b.line);
  fields.sort((a, b) => a.field.localeCompare(b.field));
  return { app: label, fields, flows };
}

/**
 * The apps `pledge qualify` reports on: the project's own `app/`, or — in
 * the framework repo — every starter template that declares PII (the kit
 * fixtures).
 */
export function piiFlowTargets(rootDir: string, frameworkRepo: boolean): Array<{ dir: string; label: string }> {
  if (frameworkRepo) {
    const templates = join(rootDir, 'packages', 'create-pledge-app', 'templates');
    if (!existsSync(templates)) return [];
    return readdirSync(templates)
      .filter((t) => statSync(join(templates, t)).isDirectory() && existsSync(join(templates, t, 'app')))
      .map((t) => ({ dir: join(templates, t, 'app'), label: `templates/${t}` }));
  }
  return existsSync(join(rootDir, 'app')) ? [{ dir: join(rootDir, 'app'), label: 'app' }] : [];
}
