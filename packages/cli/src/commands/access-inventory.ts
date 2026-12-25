/**
 * Access-control inventory: the first section of `pledge report`
 * (docs/design/compliance-report.md). Lists every server action, query,
 * server function, API route method and page, with what protects it:
 * declared permission, authentication found in code, middleware coverage,
 * signature checks, tenant scoping, CSRF, rate limiting and auditing.
 *
 * The analysis is static. It parses the app with the app's own TypeScript
 * and follows calls into the app's own functions, because real apps guard
 * through helpers (`requireContext()` throwing `UnauthorizedError`,
 * `permissions.assert(user, 'orders.read')`) or forward a route to an action
 * (`refundOrder.handleRequest(request, ctx)`). What it reports is evidence
 * found in the code ("this handler calls requireContext(), which throws
 * UnauthorizedError"), not a proof: a check behind a condition counts.
 *
 * Helpers that take the permission as a parameter (`requireRequest(req,
 * 'orders.read')`) are bound at each call site. `if (!can(user, p)) throw new
 * ForbiddenError()` counts as enforcing `p`; a bare `can()` (hiding a button)
 * does not. An entry meant to be open, like a login endpoint, says so with a
 * `// PUBLIC: <reason>` comment, as `pledge audit` asks `// SAFETY:` for escape
 * hatches.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep as pathSep } from 'node:path';
import type * as TS from 'typescript';
import { walk } from './pii-flow';

export type EntryKind = 'action' | 'query' | 'server-function' | 'route' | 'page';
export type FindingLevel = 'error' | 'warning' | 'info';

export interface AccessEntry {
  kind: EntryKind;
  /** Action/query name, `POST /api/orders`, or the page pattern. */
  name: string;
  file: string;
  line: number;
  /** Changes state: actions, server functions and non-GET route methods. */
  write: boolean;
  /** Permissions enforced: declared on the action, or asserted in code. */
  permissions: string[];
  /** Permissions only tested (`can()`), e.g. to hide a button. */
  checkedPermissions: string[];
  /** A sign-in requirement was found (guard call, 401/403 throw, enforced permission). */
  authenticated: boolean;
  /** Request authenticity is checked by a signature (webhooks). */
  signature: boolean;
  /** Covered by a middleware.ts matcher. */
  middleware: boolean;
  /** The code reads a tenant scope (`ctx.tenant`, `tenantScope()`, `withTenant()`). */
  tenantScoped: boolean;
  /** Actions: audit log on (the default) or off (`audit: false`). */
  audited?: boolean;
  /** Actions: step-up, confirmation phrase, replay protection. */
  stepUp?: boolean;
  confirm?: boolean;
  replay?: boolean;
  /** Actions this entry forwards to (`x.handleRequest()` / `x.run()`). */
  delegatesTo: string[];
  /** What the analysis found, for the reviewer: `requireContext() → throws UnauthorizedError`. */
  evidence: string[];
  /** Reason from a `// PUBLIC: <reason>` comment: open to everyone on purpose. */
  publicReason?: string;
  /** Route with `export const csrf = false`: accepts writes from other sites. */
  crossSite?: true;
  /**
   * What ran at run time (`pledge dev`, or tests with PLEDGE_ACCESS_EVIDENCE=1):
   * requests seen, and each check with how often it passed or failed.
   */
  runtime?: { requests: number; statuses: Record<string, number>; checks: Record<string, { passed: number; failed: number }> };
  /** How certain the access rule is: found in code, only observed at run time, or unknown. Set when runtime evidence exists. */
  assurance?: 'code' | 'observed' | 'unknown';
}

export interface RoleGrants {
  role: string;
  grants: string[];
  /** Declared permissions this role ends up with (wildcards expanded). */
  effective: string[];
}

export interface AccessFinding {
  level: FindingLevel;
  code: string;
  message: string;
  file?: string;
  line?: number;
}

export interface AccessInventory {
  schema: 'pledge-access/v1';
  app: string;
  settings: { csrf: 'on' | 'off'; rateLimit: 'on' | 'off'; middleware: string | null };
  entries: AccessEntry[];
  permissions: Array<{ name: string; grantedTo: string[]; usedBy: string[] }>;
  roles: RoleGrants[];
  findings: AccessFinding[];
}

export interface AccessInventoryConfig {
  rootDir: string;
  appDir?: string;
  csrf?: unknown;
  rateLimit?: unknown;
  outDir?: string;
}

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
/** Framework guards: each throws (401/403) when the caller is not allowed. */
const AUTH_GUARDS = new Set(['requireAuth', 'requireRole', 'requireStepUp', 'verifyApiKey', 'verifyJWT', 'verifyActionToken']);
const SIGNATURE_RE = /^(?:verify\w*(?:Signature|Webhook|Hmac)\w*|constructEvent|verifyWebhook)$/i;
const AUTH_ERRORS = new Set(['UnauthorizedError', 'ForbiddenError']);
/** Calls that run queries inside a tenant scope (creating one with tenantScope() is not using it). */
const TENANT_CALLS = new Set(['withTenant']);

/** Loads the app's TypeScript (it already needs one for `pledge typecheck`), else the CLI's. */
export function loadTypeScript(rootDir: string): typeof TS {
  for (const from of [join(rootDir, 'package.json'), import.meta.url]) {
    try {
      return createRequire(from)('typescript') as typeof TS;
    } catch {
      // try the next location
    }
  }
  throw new Error('pledge report access parses the app with TypeScript: install it with `npm install -D typescript`.');
}

interface Def {
  kind: 'action' | 'query';
  name: string;
  file: string;
  line: number;
  permission?: string;
  permissionsVar?: string;
  audited: boolean;
  stepUp: boolean;
  confirm: boolean;
  replay: boolean;
}

interface PermissionsDef {
  permissions: string[];
  roles: Record<string, string[]>;
  file: string;
  line: number;
}

interface Facts {
  authenticated: boolean;
  signature: boolean;
  tenantScoped: boolean;
  permissions: Set<string>;
  checked: Set<string>;
  delegates: Set<Def>;
  evidence: string[];
  dynamicPermission: boolean;
  /** Checks on a permission that is one of this function's parameters, bound at each call site. */
  paramChecks: Array<{ index: number; verb: string; enforced: boolean }>;
}

const emptyFacts = (): Facts => ({
  authenticated: false,
  signature: false,
  tenantScoped: false,
  permissions: new Set(),
  checked: new Set(),
  delegates: new Set(),
  evidence: [],
  dynamicPermission: false,
  paramChecks: [],
});

function merge(into: Facts, from: Facts, via?: string): void {
  into.authenticated ||= from.authenticated;
  into.signature ||= from.signature;
  into.tenantScoped ||= from.tenantScoped;
  into.dynamicPermission ||= from.dynamicPermission;
  for (const p of from.permissions) into.permissions.add(p);
  for (const p of from.checked) into.checked.add(p);
  for (const d of from.delegates) into.delegates.add(d);
  for (const e of from.evidence) {
    const line = via ? `${via} → ${e}` : e;
    if (!into.evidence.includes(line)) into.evidence.push(line);
  }
}

/** Sample URL for a route pattern, for matching middleware matchers. */
export function samplePath(pattern: string): string {
  return pattern
    .replace(/\[\[?\.\.\.[^\]]+\]\]?/g, 'x')
    .replace(/\[[^\]]+\]/g, 'x')
    .replace(/:[A-Za-z_]\w*\*?/g, 'x');
}

/** Whether `grant` (exact, `orders.*` or `*`) covers `permission`. */
export function grantCovers(grant: string, permission: string): boolean {
  if (grant === '*' || grant === permission) return true;
  return grant.endsWith('.*') && permission.startsWith(grant.slice(0, -1));
}

export class AccessAnalyzer {
  private readonly ts: typeof TS;
  private readonly sources = new Map<string, TS.SourceFile>();
  private readonly defs = new Map<TS.Node, Def>();
  private readonly permissionDefs = new Map<TS.Node, PermissionsDef>();
  private readonly memo = new Map<TS.Node, Facts>();

  constructor(ts: typeof TS, private readonly rootDir: string, files: string[]) {
    this.ts = ts;
    for (const file of files) {
      const text = readFileSync(file, 'utf-8');
      const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : /\.(?:m?js)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
      this.sources.set(resolve(file), ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind));
    }
    for (const sf of this.sources.values()) this.collectDefinitions(sf);
  }

  rel(file: string): string {
    return relative(this.rootDir, file).split('\\').join('/');
  }

  lineOf(node: TS.Node): number {
    const sf = node.getSourceFile();
    return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  }

  get actionDefs(): Def[] {
    return [...this.defs.values()];
  }

  /** The handler function passed to `action()` / `defineQuery()`. */
  handlerOf(def: Def): TS.Node | undefined {
    for (const [node, d] of this.defs) if (d === def) return (node as TS.CallExpression).arguments[1];
    return undefined;
  }

  get permissionsDefs(): PermissionsDef[] {
    return [...this.permissionDefs.values()];
  }

  source(file: string): TS.SourceFile | undefined {
    return this.sources.get(resolve(file));
  }

  private calleeName(expr: TS.Expression): string | undefined {
    const ts = this.ts;
    if (ts.isIdentifier(expr)) return expr.text;
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
    return undefined;
  }

  private stringValue(node: TS.Node | undefined): string | undefined {
    const ts = this.ts;
    if (!node) return undefined;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) return this.stringValue(node.expression);
    return undefined;
  }

  private stringArray(node: TS.Node | undefined): string[] {
    const ts = this.ts;
    if (!node) return [];
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return this.stringArray(node.expression);
    if (!ts.isArrayLiteralExpression(node)) return [];
    return node.elements.map((e) => this.stringValue(e)).filter((s): s is string => s !== undefined);
  }

  private prop(obj: TS.ObjectLiteralExpression, name: string): TS.Expression | undefined {
    const ts = this.ts;
    for (const p of obj.properties) {
      if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
    }
    return undefined;
  }

  /** `const x = action({…}, fn)`, `defineQuery({…}, fn)` and `definePermissions({…})`. */
  private collectDefinitions(sf: TS.SourceFile): void {
    const ts = this.ts;
    const visit = (node: TS.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = this.calleeName(node.expression);
        const arg = node.arguments[0];
        if ((callee === 'action' || callee === 'defineQuery') && arg && ts.isObjectLiteralExpression(arg)) {
          const name = this.stringValue(this.prop(arg, 'name'));
          if (name) {
            const audit = this.prop(arg, 'audit');
            const permsExpr = this.prop(arg, 'permissions');
            const stepUp = this.prop(arg, 'stepUp');
            this.defs.set(node, {
              kind: callee === 'action' ? 'action' : 'query',
              name,
              file: sf.fileName,
              line: this.lineOf(node),
              permission: this.stringValue(this.prop(arg, 'permission')),
              permissionsVar: permsExpr && ts.isIdentifier(permsExpr) ? permsExpr.text : undefined,
              audited: callee === 'action' && audit?.kind !== ts.SyntaxKind.FalseKeyword,
              stepUp: !!stepUp && stepUp.kind !== ts.SyntaxKind.FalseKeyword,
              confirm: this.prop(arg, 'confirm') !== undefined,
              replay: this.prop(arg, 'replay') !== undefined,
            });
          }
        }
        if (callee === 'definePermissions' && arg && ts.isObjectLiteralExpression(arg)) {
          const roles: Record<string, string[]> = {};
          const rolesExpr = this.prop(arg, 'roles');
          if (rolesExpr && ts.isObjectLiteralExpression(rolesExpr)) {
            for (const p of rolesExpr.properties) {
              if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) roles[p.name.text] = this.stringArray(p.initializer);
            }
          }
          this.permissionDefs.set(node, { permissions: this.stringArray(this.prop(arg, 'permissions')), roles, file: sf.fileName, line: this.lineOf(node) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  private resolveModule(fromFile: string, spec: string): string | undefined {
    if (!spec.startsWith('.')) return undefined;
    const base = resolve(dirname(fromFile), spec);
    const stem = base.replace(/\.(?:m?js|jsx)$/, '');
    for (const c of [base, ...['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs'].map((e) => stem + e), ...['index.ts', 'index.tsx', 'index.js'].map((i) => join(base, i))]) {
      if (this.sources.has(c)) return c;
    }
    return undefined;
  }

  /** The declaration `name` refers to in `sf`, following imports and re-exports across app files. */
  resolveName(sf: TS.SourceFile, name: string, seen = new Set<string>()): TS.Node | undefined {
    const ts = this.ts;
    const key = `${sf.fileName}#${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name) return st;
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer ?? d;
        }
      }
      if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
        const target = this.resolveModule(sf.fileName, st.moduleSpecifier.text);
        const clause = st.importClause;
        if (clause.name?.text === name) {
          return target ? this.resolveExport(this.sources.get(target)!, 'default', seen) : undefined;
        }
        const named = clause.namedBindings;
        if (named && ts.isNamedImports(named)) {
          for (const el of named.elements) {
            if (el.name.text === name) {
              return target ? this.resolveExport(this.sources.get(target)!, (el.propertyName ?? el.name).text, seen) : undefined;
            }
          }
        }
      }
    }
    return undefined;
  }

  private resolveExport(sf: TS.SourceFile, name: string, seen: Set<string>): TS.Node | undefined {
    const ts = this.ts;
    if (name === 'default') {
      for (const st of sf.statements) {
        if (ts.isFunctionDeclaration(st) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) return st;
        if (ts.isExportAssignment(st)) return ts.isIdentifier(st.expression) ? this.resolveName(sf, st.expression.text, seen) : st.expression;
      }
      return undefined;
    }
    const local = this.resolveName(sf, name, seen);
    if (local) return local;
    for (const st of sf.statements) {
      if (!ts.isExportDeclaration(st) || !st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      const target = this.resolveModule(sf.fileName, st.moduleSpecifier.text);
      if (!target) continue;
      const clause = st.exportClause;
      if (!clause) {
        const found = this.resolveExport(this.sources.get(target)!, name, seen);
        if (found) return found;
      } else if (ts.isNamedExports(clause)) {
        for (const el of clause.elements) {
          if (el.name.text === name) return this.resolveExport(this.sources.get(target)!, (el.propertyName ?? el.name).text, seen);
        }
      }
    }
    return undefined;
  }

  private isFunctionLike(node: TS.Node): node is TS.FunctionLikeDeclaration {
    const ts = this.ts;
    return ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node);
  }

  /** What a function (or any subtree) does about access, following calls into app functions. */
  analyze(node: TS.Node, depth = 0): Facts {
    const cached = this.memo.get(node);
    if (cached) return cached;
    const facts = emptyFacts();
    this.memo.set(node, facts); // cycle guard: a recursive call sees the partial result
    if (depth > 6) return facts;
    const ts = this.ts;
    const sf = node.getSourceFile();

    const params = this.isFunctionLike(node) ? node.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : '')) : [];

    const permissionArg = (call: TS.CallExpression, enforced: boolean, verb: string): void => {
      // permissions.assert(user, 'x') / can(user, 'x'): the permission is the 2nd argument.
      const arg = call.arguments[1] ?? call.arguments[0];
      const value = this.stringValue(arg);
      const param = !value && arg && ts.isIdentifier(arg) ? params.indexOf(arg.text) : -1;
      // A parameter is bound at each call site; only there is it known whether one is passed.
      if (param >= 0) {
        facts.paramChecks.push({ index: param, verb, enforced });
        return;
      }
      // An enforced check implies a signed-in user, whatever the permission: can(null, p) is false.
      if (enforced) facts.authenticated = true;
      if (value) {
        (enforced ? facts.permissions : facts.checked).add(value);
        facts.evidence.push(`${verb}('${value}')`);
      } else if (enforced) {
        facts.dynamicPermission = true;
        facts.evidence.push(`${verb}(<computed permission>)`);
      }
    };

    /** Binds a callee's parameter checks to this call's arguments. */
    const bindParams = (call: TS.CallExpression, callee: Facts, via: string): void => {
      for (const c of callee.paramChecks) {
        const arg = call.arguments[c.index];
        if (!arg) continue; // optional permission not passed: no check
        const value = this.stringValue(arg);
        const outer = ts.isIdentifier(arg) ? params.indexOf(arg.text) : -1;
        if (value) {
          (c.enforced ? facts.permissions : facts.checked).add(value);
          if (c.enforced) facts.authenticated = true;
          facts.evidence.push(`${via} → ${c.verb}('${value}')`);
        } else if (outer >= 0) {
          facts.paramChecks.push({ ...c, index: outer });
        } else if (c.enforced) {
          facts.authenticated = true;
          facts.dynamicPermission = true;
          facts.evidence.push(`${via} → ${c.verb}(<computed permission>)`);
        }
      }
    };

    /** `if (!x.can(user, p)) throw new ForbiddenError()`: a can() that guards. */
    const guardsWithThrow = (call: TS.Node): boolean => {
      for (let p: TS.Node | undefined = call.parent; p && !ts.isBlock(p) && !ts.isSourceFile(p); p = p.parent) {
        if (ts.isIfStatement(p)) return p.expression.pos <= call.pos && call.end <= p.expression.end && this.throwsAuthError(p.thenStatement);
        if (ts.isConditionalExpression(p)) return false;
      }
      return false;
    };

    const visit = (n: TS.Node): void => {
      if (ts.isThrowStatement(n) && n.expression && ts.isNewExpression(n.expression)) {
        const ctor = this.calleeName(n.expression.expression);
        const status = Number(this.numberValue(n.expression.arguments?.[0]));
        if ((ctor && AUTH_ERRORS.has(ctor)) || (ctor === 'HttpError' && (status === 401 || status === 403))) {
          facts.authenticated = true;
          facts.evidence.push(`throws ${ctor}${ctor === 'HttpError' ? `(${status})` : ''}`);
        }
      }
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'tenant') facts.tenantScoped = true;
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        const name = this.calleeName(callee);
        if (name && TENANT_CALLS.has(name)) facts.tenantScoped = true;
        // The app's own functions are followed first, whatever their name.
        const appTarget = ts.isIdentifier(callee) ? this.resolveName(sf, callee.text) : undefined;
        if (appTarget && this.isFunctionLike(appTarget) && this.sources.has(resolve(appTarget.getSourceFile().fileName))) {
          const via = `${(callee as TS.Identifier).text}()`;
          const sub = this.analyze(appTarget, depth + 1);
          merge(facts, sub, via);
          bindParams(n, sub, via);
        } else if (name && AUTH_GUARDS.has(name)) {
          facts.authenticated = true;
          const role = name === 'requireRole' ? this.stringValue(n.arguments[1]) : undefined;
          facts.evidence.push(`${name}(${role ? `'${role}'` : ''})`);
        } else if (name && SIGNATURE_RE.test(name)) {
          facts.signature = true;
          facts.evidence.push(`${name}() checks a signature`);
        } else if (ts.isPropertyAccessExpression(callee) && (name === 'assert' || name === 'can')) {
          permissionArg(n, name === 'assert' || guardsWithThrow(n), `${callee.expression.getText(sf)}.${name}`);
        } else if (ts.isPropertyAccessExpression(callee) && (name === 'handleRequest' || name === 'run') && ts.isIdentifier(callee.expression)) {
          const target = this.resolveName(sf, callee.expression.text);
          const def = target && this.defs.get(target);
          if (def) {
            facts.delegates.add(def);
            facts.evidence.push(`forwards to ${def.kind} ${def.name}`);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    ts.forEachChild(node, visit);
    return facts;
  }

  /** Whether `node` throws a 401/403 error (`UnauthorizedError`, `ForbiddenError`, `HttpError(401|403)`). */
  throwsAuthError(node: TS.Node): boolean {
    const ts = this.ts;
    let found = false;
    const visit = (n: TS.Node): void => {
      if (found) return;
      if (ts.isThrowStatement(n) && n.expression && ts.isNewExpression(n.expression)) {
        const ctor = this.calleeName(n.expression.expression);
        const status = this.numberValue(n.expression.arguments?.[0]);
        if ((ctor && AUTH_ERRORS.has(ctor)) || (ctor === 'HttpError' && (status === 401 || status === 403))) found = true;
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    return found;
  }

  /** Reason of a `// PUBLIC: <reason>` comment above or on the first line of `node`'s top-level statement (anywhere in a page file). */
  publicReason(node: TS.Node): string | undefined {
    const ts = this.ts;
    const sf = node.getSourceFile();
    let text: string;
    if (ts.isSourceFile(node)) text = sf.text;
    else {
      let st: TS.Node = node;
      while (st.parent && !ts.isSourceFile(st.parent)) st = st.parent;
      const firstLineEnd = sf.text.indexOf('\n', st.getStart(sf));
      text = sf.text.slice(st.getFullStart(), firstLineEnd < 0 ? st.end : firstLineEnd);
    }
    const m = /(?:\/\/|\/\*+|^\s*\*)\s*PUBLIC:\s*(.+?)\s*(?:\*\/)?\s*$/m.exec(text);
    return m?.[1] || undefined;
  }

  private numberValue(node: TS.Node | undefined): number | undefined {
    return node && this.ts.isNumericLiteral(node) ? Number(node.text) : undefined;
  }

  /** `export const matcher = [...]` or `export const config = { matcher: [...] }`. */
  middlewareMatcher(sf: TS.SourceFile): string[] | null {
    const ts = this.ts;
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        if (d.name.text === 'matcher') return this.stringArray(d.initializer).length ? this.stringArray(d.initializer) : [this.stringValue(d.initializer) ?? ''].filter(Boolean);
        if (d.name.text === 'config' && d.initializer && ts.isObjectLiteralExpression(d.initializer)) {
          const m = this.prop(d.initializer, 'matcher');
          if (m) return this.stringArray(m).length ? this.stringArray(m) : [this.stringValue(m) ?? ''].filter(Boolean);
        }
      }
    }
    return null;
  }

  /** Exported HTTP method handlers of a route file. */
  routeHandlers(sf: TS.SourceFile): Array<{ method: string; node: TS.Node }> {
    const ts = this.ts;
    const out: Array<{ method: string; node: TS.Node }> = [];
    const exported = (st: TS.Statement) => ts.canHaveModifiers(st) && (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name && HTTP_METHODS.includes(st.name.text) && exported(st)) out.push({ method: st.name.text, node: st });
      if (ts.isVariableStatement(st) && exported(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && HTTP_METHODS.includes(d.name.text)) out.push({ method: d.name.text, node: d.initializer ?? d });
        }
      }
    }
    return out;
  }

  /** `serverAction(fn, …)` calls: server functions with no declared permission. */
  serverFunctions(): Array<{ id: string; file: string; line: number; node: TS.Node }> {
    const ts = this.ts;
    const out: Array<{ id: string; file: string; line: number; node: TS.Node }> = [];
    for (const sf of this.sources.values()) {
      const visit = (n: TS.Node): void => {
        if (ts.isCallExpression(n) && this.calleeName(n.expression) === 'serverAction' && n.arguments[0]) {
          const opts = n.arguments[1];
          const id = opts && ts.isObjectLiteralExpression(opts) ? this.stringValue(this.prop(opts, 'id')) : undefined;
          const parent = n.parent;
          const varName = ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) ? parent.name.text : undefined;
          out.push({ id: id ?? varName ?? `serverAction@${this.rel(sf.fileName)}:${this.lineOf(n)}`, file: sf.fileName, line: this.lineOf(n), node: n.arguments[0] });
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    return out;
  }
}

export interface RouteInfo {
  pattern: string;
  filePath: string;
  /** A layout guards every page in its folder and below. */
  kind: 'route' | 'page' | 'layout';
}

/** Route files as the framework resolves them, classified by file name. */
export function routeInfos(routes: Array<{ pattern: string; filePath: string; isLayout?: boolean }>): RouteInfo[] {
  const out: RouteInfo[] = [];
  for (const r of routes) {
    const base = r.filePath.split(/[\\/]/).pop() ?? '';
    const kind = r.isLayout || /^layout\./.test(base) ? 'layout' : /^route\./.test(base) ? 'route' : /^page\./.test(base) ? 'page' : null;
    if (kind) out.push({ pattern: r.pattern, filePath: r.filePath, kind });
  }
  return out;
}

/** Builds the inventory. `routes` come from the framework's own route resolution. */
export function buildAccessInventory(
  config: AccessInventoryConfig,
  routes: RouteInfo[],
  matcherFor: (patterns: string[]) => (pathname: string) => boolean,
  ts: typeof TS = loadTypeScript(config.rootDir),
): AccessInventory {
  const rootDir = resolve(config.rootDir);
  const outDir = resolve(rootDir, typeof config.outDir === 'string' ? config.outDir : '.pledge');
  const files = walk(rootDir).filter((f) => !resolve(f).startsWith(outDir) && !/[\\/]templates[\\/]/.test(relative(rootDir, f)));
  const an = new AccessAnalyzer(ts, rootDir, files);
  const entries: AccessEntry[] = [];

  // Middleware: app/middleware.* or middleware.* at the root.
  const appDir = join(rootDir, config.appDir ?? 'app');
  const mwFile = ['middleware.ts', 'middleware.js', 'middleware.mts', 'middleware.mjs']
    .flatMap((n) => [join(appDir, n), join(rootDir, n)])
    .find((f) => existsSync(f) && an.source(f));
  const mwSource = mwFile ? an.source(mwFile) : undefined;
  const mwMatcher = mwSource ? an.middlewareMatcher(mwSource) : null;
  const mwMatches = mwSource ? (mwMatcher ? matcherFor(mwMatcher) : () => true) : () => false;
  const mwFacts = mwSource ? an.analyze(mwSource) : emptyFacts();

  const entry = (kind: EntryKind, name: string, file: string, line: number, write: boolean, facts: Facts, extra: Partial<AccessEntry> = {}, pattern?: string): AccessEntry => {
    const covered = pattern !== undefined && mwMatches(samplePath(pattern));
    const permissions = new Set(facts.permissions);
    let authenticated = facts.authenticated;
    const evidence = [...facts.evidence];
    for (const d of facts.delegates) {
      if (d.permission) {
        permissions.add(d.permission);
        authenticated = true;
      }
    }
    if (covered && (mwFacts.authenticated || mwFacts.permissions.size)) {
      authenticated = true;
      evidence.push(`middleware ${an.rel(mwFile!)}${mwMatcher ? ` (matcher ${mwMatcher.join(', ')})` : ''}: ${mwFacts.evidence.join('; ') || 'runs'}`);
      for (const p of mwFacts.permissions) permissions.add(p);
    } else if (covered) {
      evidence.push(`middleware ${an.rel(mwFile!)} runs (no access check found in it)`);
    }
    return {
      kind,
      name,
      file: an.rel(file),
      line,
      write,
      permissions: [...permissions].sort(),
      checkedPermissions: [...facts.checked].filter((p) => !permissions.has(p)).sort(),
      authenticated,
      signature: facts.signature,
      middleware: covered,
      tenantScoped: facts.tenantScoped,
      delegatesTo: [...facts.delegates].map((d) => d.name).sort(),
      evidence,
      ...extra,
    };
  };

  // Actions and queries: the declaration is the access rule.
  for (const def of an.actionDefs) {
    const handler = an.handlerOf(def);
    const facts = handler ? an.analyze(handler) : emptyFacts();
    if (def.permission) {
      facts.permissions.add(def.permission);
      facts.authenticated = true;
      facts.evidence.unshift(`declares permission '${def.permission}'`);
    }
    entries.push(entry(def.kind, def.name, def.file, def.line, def.kind === 'action', facts, {
      publicReason: handler ? an.publicReason(handler) : undefined,
      ...(def.kind === 'action' ? { audited: def.audited, stepUp: def.stepUp, confirm: def.confirm, replay: def.replay } : {}),
    }));
  }

  for (const fn of an.serverFunctions()) {
    entries.push(entry('server-function', fn.id, fn.file, fn.line, true, an.analyze(fn.node), { publicReason: an.publicReason(fn.node) }));
  }

  const layouts = routes.filter((r) => r.kind === 'layout').map((r) => ({ dir: dirname(resolve(r.filePath)), sf: an.source(r.filePath) }));
  for (const route of routes) {
    const sf = an.source(route.filePath);
    if (!sf || route.kind === 'layout') continue;
    if (route.kind === 'route') {
      const crossSite = /^\s*export\s+(?:(?:const|let|var)\s+csrf\s*(?::[^=]+)?=\s*false\b|\{[^}]*\bcsrf\b)/m.test(sf.text) || undefined;
      for (const h of an.routeHandlers(sf)) {
        entries.push(entry('route', `${h.method} ${route.pattern}`, sf.fileName, an.lineOf(h.node), !['GET', 'HEAD', 'OPTIONS'].includes(h.method), an.analyze(h.node), { publicReason: an.publicReason(h.node), ...(crossSite && !['GET', 'HEAD', 'OPTIONS'].includes(h.method) ? { crossSite } : {}) }, route.pattern));
      }
    } else {
      const facts = emptyFacts();
      merge(facts, an.analyze(sf));
      const pageDir = dirname(resolve(route.filePath));
      for (const l of layouts) {
        if (!l.sf || !(pageDir === l.dir || pageDir.startsWith(l.dir + (l.dir.endsWith('\\') || l.dir.endsWith('/') ? '' : pathSep)))) continue;
        const lf = an.analyze(l.sf);
        if (lf.authenticated || lf.permissions.size) merge(facts, lf, `layout ${an.rel(l.sf.fileName)}`);
      }
      entries.push(entry('page', route.pattern, sf.fileName, 1, false, facts, { publicReason: an.publicReason(sf) }, route.pattern));
    }
  }

  // Runtime evidence: what each route and page actually checked.
  const runtime = readRuntimeEvidence(rootDir);
  if (runtime) {
    for (const e of entries) {
      if (e.kind !== 'route' && e.kind !== 'page') continue;
      const method = e.kind === 'page' ? 'GET' : e.name.split(' ')[0];
      const seen = runtime[e.file]?.[method];
      if (!seen) continue;
      e.runtime = { requests: seen.requests, statuses: seen.statuses, checks: seen.checks };
      const ranChecks = Object.keys(seen.checks).some((k) => k !== 'session-read');
      e.assurance = e.authenticated || e.signature || e.permissions.length || e.publicReason ? 'code' : ranChecks ? 'observed' : 'unknown';
      if (ranChecks) e.evidence.push(`observed at run time over ${seen.requests} request(s): ${Object.entries(seen.checks).map(([k, v]) => `${k} (passed ${v.passed}, failed ${v.failed})`).join(', ')}`);
    }
  }

  // Permissions and roles.
  const declared = new Set<string>();
  const roles: RoleGrants[] = [];
  for (const def of an.permissionsDefs) {
    for (const p of def.permissions) declared.add(p);
  }
  for (const def of an.permissionsDefs) {
    for (const [role, grants] of Object.entries(def.roles)) {
      roles.push({ role, grants, effective: [...declared].filter((p) => grants.some((g) => grantCovers(g, p))).sort() });
    }
  }
  const used = new Map<string, string[]>();
  for (const e of entries) {
    for (const p of [...e.permissions, ...e.checkedPermissions]) used.set(p, [...(used.get(p) ?? []), e.name]);
  }
  const allPermissions = [...new Set([...declared, ...used.keys()])].sort();
  const permissions = allPermissions.map((name) => ({
    name,
    grantedTo: roles.filter((r) => r.grants.some((g) => grantCovers(g, name))).map((r) => r.role),
    usedBy: used.get(name) ?? [],
  }));

  // Findings.
  const findings: AccessFinding[] = [];
  const csrf = config.csrf === false ? 'off' : 'on';
  const rateLimit = config.rateLimit === false ? 'off' : 'on';
  if (csrf === 'off') findings.push({ level: 'error', code: 'ACCESS_CSRF_OFF', message: 'csrf: false in pledge.config: form posts and actions accept cross-site requests.' });
  if (rateLimit === 'off') findings.push({ level: 'warning', code: 'ACCESS_RATE_LIMIT_OFF', message: 'rateLimit: false in pledge.config: no request or action is rate limited.' });
  for (const e of entries) {
    const at = { file: e.file, line: e.line };
    const guarded = e.authenticated || e.signature;
    if (e.publicReason && !guarded) {
      findings.push({ level: 'info', code: 'ACCESS_PUBLIC_BY_INTENT', message: `${e.kind} ${e.name} is public on purpose: ${e.publicReason}`, ...at });
    } else if (e.write && !guarded && e.assurance === 'observed' && runtimeAlwaysChecked(e)) {
      findings.push({ level: 'warning', code: 'ACCESS_GUARD_RUNTIME_ONLY', message: `${e.kind} ${e.name} changes state; no check was found in its code, but every request seen at run time ran one (${Object.keys(e.runtime!.checks).join(', ')}). Make it visible in code (a framework guard or permissions.guard()) so the report can prove it.`, ...at });
    } else if (e.write && !guarded) {
      findings.push({ level: 'error', code: 'ACCESS_UNGUARDED_WRITE', message: `${e.kind} ${e.name} changes state but no permission, sign-in check or signature check was found (add one, or a // PUBLIC: <reason> comment if it is meant to be open).`, ...at });
    } else if ((e.kind === 'action' || e.kind === 'query') && !e.evidence.some((x) => x.startsWith('declares permission'))) {
      findings.push({ level: 'warning', code: 'ACCESS_NO_DECLARED_PERMISSION', message: `${e.kind} ${e.name} declares no permission; it relies on checks in its code (${e.evidence.join('; ') || 'none found'}).`, ...at });
    } else if (!e.write && !guarded) {
      findings.push({ level: 'info', code: 'ACCESS_PUBLIC', message: `${e.kind} ${e.name} is public: no sign-in or permission check was found.`, ...at });
    }
    if (e.publicReason && guarded) findings.push({ level: 'warning', code: 'ACCESS_PUBLIC_BUT_GUARDED', message: `${e.kind} ${e.name} is marked PUBLIC but has a sign-in or permission check: remove the comment or the check.`, ...at });
    if (guarded && e.runtime && !Object.keys(e.runtime.checks).length && Object.entries(e.runtime.statuses).some(([s, n]) => s.startsWith('2') && n > 0)) {
      findings.push({ level: 'info', code: 'ACCESS_GUARD_NOT_OBSERVED', message: `${e.kind} ${e.name} has a check in code, but no framework guard ran in ${e.runtime.requests} request(s) at run time (one answered 2xx). Check that the guard is on every path, or that it is a custom check the framework cannot see.`, ...at });
    }
    if (e.crossSite && !e.signature) findings.push({ level: 'warning', code: 'ACCESS_CSRF_ROUTE_OFF', message: `${e.kind} ${e.name} has csrf = false and no signature check was found: a page on another site can make a visitor's browser do this.`, ...at });
    if (e.audited === false) findings.push({ level: 'warning', code: 'ACCESS_AUDIT_OFF', message: `action ${e.name} has audit: false: its runs are not in the audit log.`, ...at });
  }
  if (an.permissionsDefs.length) {
    for (const p of permissions) {
      if (p.usedBy.length && !p.grantedTo.length) findings.push({ level: 'error', code: 'ACCESS_PERMISSION_UNGRANTED', message: `permission ${p.name} is required by ${p.usedBy.join(', ')} but no role grants it: nobody can use them.` });
      if (!p.usedBy.length) findings.push({ level: 'warning', code: 'ACCESS_PERMISSION_UNUSED', message: `permission ${p.name} is declared but nothing requires it.` });
    }
    for (const r of roles) {
      if (r.grants.includes('*')) findings.push({ level: 'info', code: 'ACCESS_WILDCARD_ROLE', message: `role ${r.role} grants every permission (*), including ones added later.` });
    }
  }
  const dynamic = entries.filter((e) => e.evidence.some((x) => x.includes('<computed permission>')));
  for (const e of dynamic) findings.push({ level: 'warning', code: 'ACCESS_COMPUTED_PERMISSION', message: `${e.kind} ${e.name} checks a computed permission: the report cannot say which.`, file: e.file, line: e.line });

  const order: Record<FindingLevel, number> = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level] || (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0));
  const kindOrder: Record<EntryKind, number> = { action: 0, query: 1, 'server-function': 2, route: 3, page: 4 };
  entries.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.name.localeCompare(b.name));

  let app = relative(dirname(rootDir), rootDir);
  try {
    app = (JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8')) as { name?: string }).name ?? app;
  } catch {
    // no package.json
  }
  return {
    schema: 'pledge-access/v1',
    app,
    settings: { csrf, rateLimit, middleware: mwFile ? an.rel(mwFile) : null },
    entries,
    permissions,
    roles,
    findings,
  };
}

/** Every request seen ran at least one check (passed or failed). */
function runtimeAlwaysChecked(e: AccessEntry): boolean {
  if (!e.runtime) return false;
  // A session read is not enforcement: it never makes a write count as guarded.
  const guards = Object.entries(e.runtime.checks).filter(([k]) => k !== 'session-read').map(([, c]) => c);
  const most = Math.max(0, ...guards.map((c) => c.passed + c.failed));
  return most >= e.runtime.requests;
}

/** `.pledge/access-evidence.json` (written by the server in dev and tests), or null. */
function readRuntimeEvidence(rootDir: string): Record<string, Record<string, { requests: number; statuses: Record<string, number>; checks: Record<string, { passed: number; failed: number }> }>> | null {
  try {
    const doc = JSON.parse(readFileSync(join(rootDir, '.pledge', 'access-evidence.json'), 'utf-8')) as { schema?: string; routes?: unknown };
    return doc.schema === 'pledge-access-evidence/v1' && doc.routes && typeof doc.routes === 'object' ? (doc.routes as never) : null;
  } catch {
    return null;
  }
}

const yes = (b: boolean | undefined) => (b ? 'yes' : 'no');

/** Markdown for a pull request, a wiki or the HTML report. */
export function renderAccessMarkdown(inv: AccessInventory): string {
  const lines: string[] = [
    `# Access control: ${inv.app}`,
    '',
    `CSRF ${inv.settings.csrf}, rate limiting ${inv.settings.rateLimit}, middleware ${inv.settings.middleware ?? 'none'}.`,
    '',
    '| Entry | Kind | Permission | Signed in | Tenant | Middleware | Audited |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const e of inv.entries) {
    const perm = e.permissions.length ? e.permissions.map((p) => `\`${p}\``).join(', ') : e.signature ? 'signature' : '—';
    const audited = e.kind === 'action' ? yes(e.audited) : 'n/a';
    lines.push(`| \`${e.name}\` | ${e.kind} | ${perm} | ${e.publicReason && !e.authenticated ? 'public' : yes(e.authenticated)} | ${yes(e.tenantScoped)} | ${yes(e.middleware)} | ${audited} |`);
  }
  if (inv.roles.length) {
    lines.push('', '## Roles', '');
    for (const r of inv.roles) lines.push(`- **${r.role}**: ${r.grants.includes('*') ? 'everything (`*`)' : r.effective.map((p) => `\`${p}\``).join(', ') || 'nothing'}`);
  }
  lines.push('', '## Findings', '');
  if (!inv.findings.length) lines.push('None.');
  for (const f of inv.findings) lines.push(`- **${f.level}** \`${f.code}\`: ${f.message}${f.file ? ` (${f.file}:${f.line})` : ''}`);
  lines.push('', '## Evidence', '');
  for (const e of inv.entries) lines.push(`- \`${e.name}\` (${e.file}:${e.line}): ${[...(e.publicReason ? [`PUBLIC: ${e.publicReason}`] : []), ...e.evidence].join('; ') || 'no access check found'}`);
  return `${lines.join('\n')}\n`;
}

/** The terminal summary. */
export function formatAccessSummary(inv: AccessInventory): string[] {
  const count = (k: EntryKind) => inv.entries.filter((e) => e.kind === k).length;
  const errors = inv.findings.filter((f) => f.level === 'error');
  const warnings = inv.findings.filter((f) => f.level === 'warning');
  const writes = inv.entries.filter((e) => e.write);
  const publicWrites = writes.filter((e) => e.publicReason && !e.authenticated && !e.signature).length;
  const out = [
    `  Access control: ${inv.app}`,
    `    ${count('action')} action(s), ${count('query')} quer${count('query') === 1 ? 'y' : 'ies'}, ${count('server-function')} server function(s), ${count('route')} route method(s), ${count('page')} page(s)`,
    `    ${writes.filter((e) => e.authenticated || e.signature).length}/${writes.length} writes guarded${publicWrites ? ` (${publicWrites} public on purpose)` : ''} · CSRF ${inv.settings.csrf} · rate limit ${inv.settings.rateLimit} · ${inv.roles.length} role(s)`,
  ];
  for (const f of [...errors, ...warnings]) out.push(`    ${f.level === 'error' ? '✖' : '⚠'} ${f.code}: ${f.message}${f.file ? ` (${f.file}:${f.line})` : ''}`);
  if (!errors.length && !warnings.length) out.push('    ✓ no errors or warnings');
  return out;
}
