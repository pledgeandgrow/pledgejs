/**
 * Under `security: 'strict'` the helpers of `pledgestack/server` that hand out
 * unchecked request input throw. Finding that out from a page that fails is
 * too late, so `pledge build` looks for the calls and stops, naming each one.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type * as TS from 'typescript';
import type { PledgeConfig } from 'pledgestack-shared';
import { loadTypeScript } from './access-inventory';

const HELPERS = new Set(['params', 'searchParams', 'headers', 'cookies']);
const SKIP = /^(node_modules|public|tests?|e2e|dist|out|coverage)$|^\./;

export interface RawInputCall {
  file: string;
  line: number;
  helper: string;
}

/** The calls in one file that read raw input: `cookies()`, but not `cookies((jar) => …)`, which writes. */
export function rawInputCalls(ts: typeof TS, file: string, text: string): RawInputCall[] {
  if (!text.includes('pledgestack/server')) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = new Map<string, string>();
  for (const s of source.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || s.moduleSpecifier.text !== 'pledgestack/server') continue;
    const bindings = s.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const e of bindings.elements) {
      const imported = (e.propertyName ?? e.name).text;
      if (HELPERS.has(imported)) names.set(e.name.text, imported);
    }
  }
  const calls: RawInputCall[] = [];
  const visit = (node: TS.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length === 0 && ts.isIdentifier(node.expression)) {
      const helper = names.get(node.expression.text);
      if (helper) calls.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, helper });
    }
    ts.forEachChild(node, visit);
  };
  if (names.size) visit(source);
  return calls;
}

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.test(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.[mc]?[jt]sx?$/.test(entry.name) && !/\.(test|spec|d)\.[mc]?[jt]sx?$/.test(entry.name)) yield path;
  }
}

/** Every raw read in the app, or none when the app is not strict or has no TypeScript to parse it with. */
export function findStrictRawInput(config: Pick<PledgeConfig, 'rootDir' | 'security'>): RawInputCall[] {
  if (config.security !== 'strict') return [];
  let ts: typeof TS;
  try {
    ts = loadTypeScript(config.rootDir);
  } catch {
    return [];
  }
  return [...sources(config.rootDir)].flatMap((path) => rawInputCalls(ts, relative(config.rootDir, path).split('\\').join('/'), readFileSync(path, 'utf8')));
}

export function strictRawInputMessage(calls: RawInputCall[]): string {
  return [
    `\n  ✖ security: 'strict' refuses request input that no schema has checked. ${calls.length === 1 ? 'This call throws' : 'These calls throw'} when a visitor opens the page:`,
    ...calls.slice(0, 20).map((c) => `      ${c.file}:${c.line}  ${c.helper}()`),
    ...(calls.length > 20 ? [`      … and ${calls.length - 20} more`] : []),
    `    Read it through a schema: cookie('name', f.string()) for one cookie, or validate(schema, untrustedInput().cookies).`,
    `    To update first and migrate later, remove security: 'strict' for now: the calls then work, with a warning in pledge dev.\n`,
  ].join('\n');
}
