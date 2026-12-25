import type { Rule, Scope } from 'eslint';

/**
 * Unchecked input in route handlers that take a web `Request`, in pages and
 * from the request helpers (ROADMAP-5 goal 526), for
 * `pledge/no-unvalidated-input`. The types say nothing there:
 * `request.formData()`, `request.json()` and a page's `searchParams` look
 * like any other value. So the value is followed to where it is used, and
 * reported unless every use hands it to a schema.
 *
 * Sources:
 *  - `request.formData()`, `request.json()`, `new URL(request.url).searchParams`,
 *    and `JSON.parse` / `new URLSearchParams` of `request.text()`, where
 *    `request` is typed `Request` or is the parameter of an exported
 *    `GET`, `POST`, …;
 *  - `params` and `searchParams` of a page component, and the params of its
 *    `generateMetadata`, unless the page's `input` export has a schema for them;
 *  - `cookies()`, `headers()`, `params()` and `searchParams()` of `pledgestack/server`.
 *
 * Request headers read with `request.headers.get()` are not followed: most
 * are read to compare them, and a schema for one header adds nothing.
 */

type AnyNode = { type: string; parent?: AnyNode; [k: string]: unknown };

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
/** Calls that check what they are given. */
const CHECKS = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync', 'parseForm', 'parseOrThrow', 'validate', 'safeValidate', 'check', 'checkString']);
const CHECK_FUNCTIONS = new Set(['validate', 'safeValidate', 'untrusted', 'verifyCsrf']);
/** Objects whose `parse` checks nothing about the input. */
const NOT_SCHEMAS = new Set(['JSON', 'Date', 'URL', 'path', 'qs', 'querystring', 'cookie', 'cookies']);
/** Methods that hand on (a part of) the same input. */
const READERS = new Set(['get', 'getAll', 'entries', 'catch', 'clone']);
const HELPERS: Record<string, string> = { cookies: 'cookies', headers: 'headers', params: 'params', searchParams: 'query' };
const SERVER_MODULES = new Set(['pledgestack/server', 'pledgestack-server']);
const PAGE_FILE = /(?:^|[\\/])page\.[cm]?[jt]sx?$/;

function propName(member: AnyNode): string | undefined {
  const prop = member.property as AnyNode;
  if (!member.computed && prop.type === 'Identifier') return prop.name as string;
  return prop.type === 'Literal' && typeof prop.value === 'string' ? prop.value : undefined;
}

function keyName(p: AnyNode): string | undefined {
  const key = p.key as AnyNode | undefined;
  if (!key) return undefined;
  if (!p.computed && key.type === 'Identifier') return key.name as string;
  return key.type === 'Literal' ? String(key.value) : undefined;
}

function isFunction(node: AnyNode | null | undefined): node is AnyNode {
  return !!node && (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression');
}

function typeName(param: AnyNode): string | undefined {
  const type = (param.typeAnnotation as AnyNode | undefined)?.typeAnnotation as AnyNode | undefined;
  const name = type?.type === 'TSTypeReference' ? type.typeName as AnyNode : undefined;
  return name?.type === 'Identifier' ? name.name as string : undefined;
}

/** Whether `call` hands its argument to a schema. */
function isCheck(call: AnyNode): boolean {
  const callee = call.callee as AnyNode;
  if (callee.type === 'Identifier') return CHECK_FUNCTIONS.has(callee.name as string);
  if (callee.type !== 'MemberExpression') return false;
  const object = callee.object as AnyNode;
  return CHECKS.has(propName(callee) ?? '') && !(object.type === 'Identifier' && NOT_SCHEMAS.has(object.name as string));
}

const isNamed = (node: unknown, name: string): boolean => (node as AnyNode).type === 'Identifier' && (node as AnyNode).name === name;

/** `JSON.parse(…)` or `new URLSearchParams(…)`: text becomes readable input. */
function parsesText(node: AnyNode): boolean {
  const callee = node.callee as AnyNode;
  if (node.type === 'NewExpression') return isNamed(callee, 'URLSearchParams');
  return callee.type === 'MemberExpression' && isNamed(callee.object, 'JSON') && propName(callee) === 'parse';
}

export const RAW_FLOW_MESSAGES = {
  flow: '{{what}} is used without a schema. {{fix}}',
} as const;

export function rawInputFlow(context: Rule.RuleContext): Rule.RuleListener {
  const sourceCode = context.sourceCode ?? context.getSourceCode();
  const isPage = PAGE_FILE.test(context.filename ?? context.getFilename());

  function variableOf(id: AnyNode): Scope.Variable | undefined {
    let scope: Scope.Scope | null = sourceCode.getScope(id as never);
    while (scope) {
      const found = scope.set.get(id.name as string);
      if (found) return found;
      scope = scope.upper;
    }
    return undefined;
  }

  const reads = (v: Scope.Variable | undefined): AnyNode[] => (v?.references ?? []).filter((r) => r.isRead()).map((r) => r.identifier as unknown as AnyNode);

  /** The variables a pattern binds, below `pattern` in the declaration `owner`. */
  function boundBy(owner: AnyNode, pattern: AnyNode): Scope.Variable[] {
    const range = pattern.range as [number, number];
    return sourceCode.getDeclaredVariables(owner as never).filter((v) => v.identifiers.some((i) => i.range![0] >= range[0] && i.range![1] <= range[1]));
  }

  /** Whether every use of `node`, an expression holding raw input, ends at a schema. `text`: a body not parsed yet. */
  function checked(node: AnyNode, text = false, seen = new Set<unknown>()): boolean {
    const parent = node.parent;
    if (!parent) return true;
    const all = (nodes: AnyNode[]) => nodes.every((n) => checked(n, text, seen));
    const variables = (vars: Array<Scope.Variable | undefined>) => vars.every((v) => {
      if (!v || seen.has(v)) return true;
      seen.add(v);
      return all(reads(v));
    });
    switch (parent.type) {
      case 'AwaitExpression':
      case 'TSNonNullExpression':
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'ChainExpression':
        return checked(parent, text, seen);
      case 'LogicalExpression':
        return parent.operator === '&&' && parent.left === node ? true : checked(parent, text, seen);
      case 'ConditionalExpression':
        return parent.test === node || checked(parent, text, seen);
      // Whether there is any input at all.
      case 'IfStatement':
      case 'UnaryExpression':
      case 'ExpressionStatement':
        return true;
      case 'BinaryExpression': {
        const other = (parent.left === node ? parent.right : parent.left) as AnyNode;
        if (parent.operator === 'instanceof' || isNamed(other, 'undefined') || (other.type === 'Literal' && other.value === null)) return true;
        return text;
      }
      case 'VariableDeclarator':
        return variables(boundBy(parent, parent.id as AnyNode));
      case 'AssignmentExpression':
        return (parent.left as AnyNode).type === 'Identifier' ? variables([variableOf(parent.left as AnyNode)]) : text;
      case 'MemberExpression': {
        if (parent.object !== node) return text;
        const call = parent.parent;
        if (call?.type === 'CallExpression' && call.callee === parent) return READERS.has(propName(parent) ?? '') ? checked(call, text, seen) : text;
        return checked(parent, text, seen);
      }
      case 'NewExpression':
      case 'CallExpression': {
        if (parent.callee === node) return true;
        if (parsesText(parent)) return text ? checked(parent, false, seen) : false;
        if (text || (parent.type === 'CallExpression' && isCheck(parent))) return true;
        const callee = parent.callee as AnyNode;
        return callee.type === 'MemberExpression' && isNamed(callee.object, 'Object') && propName(callee) === 'fromEntries' && checked(parent, text, seen);
      }
      default:
        return text;
    }
  }

  function report(node: AnyNode, what: string, fix: string) {
    context.report({ node: node as never, messageId: 'flow', data: { what, fix } });
  }

  /** Skips `.clone()` and wrappers: `(await request).clone().formData()`. */
  function memberCall(node: AnyNode): { name: string; call: AnyNode } | undefined {
    const member = node.parent;
    if (member?.type !== 'MemberExpression' || member.object !== node) return undefined;
    const call = member.parent;
    if (call?.type !== 'CallExpression' || call.callee !== member) return undefined;
    const name = propName(member);
    return name === 'clone' ? memberCall(call) : name ? { name, call } : undefined;
  }

  const SEARCH = 'The query string (`searchParams`)';
  const SEARCH_FIX = 'Pass it to a schema: `Params.validate(new URL(request.url).searchParams)` with `defineSearchParams()`.';

  /** `node` holds a URL of the request: its `searchParams` are input. */
  function followUrl(node: AnyNode) {
    const parent = node.parent;
    if (parent?.type === 'MemberExpression' && parent.object === node && propName(parent) === 'searchParams') {
      if (!checked(parent)) report(parent, SEARCH, SEARCH_FIX);
    } else if (parent?.type === 'VariableDeclarator' && parent.init === node) {
      const id = parent.id as AnyNode;
      if (id.type === 'Identifier') reads(boundBy(parent, id)[0]).forEach(followUrl);
      else if (id.type === 'ObjectPattern') {
        for (const p of id.properties as AnyNode[]) {
          if (keyName(p) === 'searchParams' && !boundBy(parent, p.value as AnyNode).every((v) => reads(v).every((r) => checked(r)))) report(p, SEARCH, SEARCH_FIX);
        }
      }
    }
  }

  function followRequest(variable: Scope.Variable | undefined) {
    for (const ref of reads(variable)) {
      const read = memberCall(ref);
      if (read?.name === 'formData' && !checked(read.call)) {
        report(read.call, 'The form post (`formData()`)', 'Pass it to a schema: `Schema.parseForm(await request.formData())` with `defineSchema()`.');
      } else if (read?.name === 'json' && !checked(read.call)) {
        report(read.call, 'The request body (`json()`)', 'Pass it to a schema: `Schema.parse(await request.json())` with `defineSchema()`.');
      } else if (read?.name === 'text' && !checked(read.call, true)) {
        report(read.call, 'The request body (`text()`)', 'Pass what is parsed from it to a schema: `Schema.parse(JSON.parse(text))`.');
      }
      const member = ref.parent;
      const use = member?.parent;
      if (member?.type === 'MemberExpression' && member.object === ref && propName(member) === 'url' && use?.type === 'NewExpression' && isNamed(use.callee, 'URL')) followUrl(use);
    }
  }

  /** `export const POST = …` or `export function POST`, also through wrappers: `POST = action(async (request) => …)`. */
  function isMethodHandler(fn: AnyNode): boolean {
    if (fn.type === 'FunctionDeclaration') return fn.parent?.type === 'ExportNamedDeclaration' && METHODS.has(((fn.id as AnyNode | null)?.name as string) ?? '');
    let node = fn.parent;
    while (node?.type === 'CallExpression') node = node.parent;
    return node?.type === 'VariableDeclarator' && METHODS.has((node.id as AnyNode).name as string) && node.parent?.parent?.type === 'ExportNamedDeclaration';
  }

  function onFunction(fn: AnyNode) {
    (fn.params as AnyNode[]).forEach((param, i) => {
      if (param.type !== 'Identifier') return;
      const type = typeName(param);
      if (type === 'Request' || (i === 0 && type === undefined && isMethodHandler(fn))) followRequest(boundBy(fn, param)[0]);
    });
  }

  /** The parts a page's `export const input = { … }` has schemas for. */
  function checkedParts(program: AnyNode): Set<string> {
    for (const node of program.body as AnyNode[]) {
      const declaration = node.type === 'ExportNamedDeclaration' ? node.declaration as AnyNode | null : null;
      if (declaration?.type !== 'VariableDeclaration') continue;
      for (const d of declaration.declarations as AnyNode[]) {
        if (!isNamed(d.id, 'input')) continue;
        let init = d.init as AnyNode | null;
        while (init && (init.type === 'TSAsExpression' || init.type === 'TSSatisfiesExpression')) init = init.expression as AnyNode;
        if (init?.type === 'ObjectExpression') return new Set((init.properties as AnyNode[]).map((p) => keyName(p) ?? ''));
      }
    }
    return new Set();
  }

  function onPage(program: AnyNode) {
    const parts = checkedParts(program);
    const fixFor = (part: string) => `Export a schema for it: \`export const input = { ${part}: Schema }\`, and the page gets the checked values.`;
    const followPart = (part: string, vars: Scope.Variable[], at: AnyNode) => {
      if (!parts.has(part) && !vars.every((v) => reads(v).every((r) => checked(r)))) report(at, part === 'params' ? 'The route params (`params`)' : 'The query string (`searchParams`)', fixFor(part));
    };
    const onProps = (fn: AnyNode) => {
      const param = (fn.params as AnyNode[])[0];
      if (param?.type === 'ObjectPattern') {
        for (const p of param.properties as AnyNode[]) {
          const part = keyName(p);
          if (part === 'params' || part === 'searchParams') followPart(part, boundBy(fn, p.value as AnyNode), p);
        }
      } else if (param?.type === 'Identifier') {
        for (const ref of reads(boundBy(fn, param)[0])) {
          const member = ref.parent;
          const part = member?.type === 'MemberExpression' && member.object === ref ? propName(member) : undefined;
          if ((part === 'params' || part === 'searchParams') && !parts.has(part) && !checked(member!)) report(member!, `The page's \`${part}\``, fixFor(part));
        }
      }
    };
    const functions = new Map<string, AnyNode>();
    for (const node of program.body as AnyNode[]) {
      const declaration = (node.type.startsWith('Export') ? node.declaration : node) as AnyNode | null;
      if (declaration?.type === 'FunctionDeclaration' && declaration.id) functions.set((declaration.id as AnyNode).name as string, declaration);
      if (declaration?.type === 'VariableDeclaration') {
        for (const d of declaration.declarations as AnyNode[]) if (isFunction(d.init as AnyNode | null)) functions.set((d.id as AnyNode).name as string, d.init as AnyNode);
      }
    }
    for (const node of program.body as AnyNode[]) {
      if (node.type !== 'ExportDefaultDeclaration') continue;
      const page = node.declaration as AnyNode;
      const fn = page.type === 'Identifier' ? functions.get(page.name as string) : page;
      if (isFunction(fn)) onProps(fn);
    }
    const metadata = functions.get('generateMetadata');
    const param = metadata && (metadata.params as AnyNode[])[0];
    if (metadata && param) followPart('params', boundBy(metadata, param), param);
  }

  const helpers = new Map<string, string>();
  return {
    ImportDeclaration(node) {
      if (!SERVER_MODULES.has(String(node.source.value))) return;
      for (const s of node.specifiers) {
        const imported = s.type === 'ImportSpecifier' ? (s.imported as { name?: string }).name : undefined;
        if (imported && Object.hasOwn(HELPERS, imported)) helpers.set(s.local.name, imported);
      }
    },
    CallExpression(node) {
      const callee = node.callee;
      const helper = callee.type === 'Identifier' ? helpers.get(callee.name) : undefined;
      // With a setter it writes the response.
      if (!helper || node.arguments.length > 0 || variableOf(callee as unknown as AnyNode)?.defs[0]?.type !== 'ImportBinding') return;
      report(node as unknown as AnyNode, `\`${helper}()\``, `Read \`validate(schema, untrustedInput().${HELPERS[helper]})\`${helper === 'cookies' ? ", or one cookie with `cookie('name', schema)`" : ''} (\`security: 'strict'\` refuses \`${helper}()\`).`);
    },
    FunctionDeclaration: (node) => onFunction(node as unknown as AnyNode),
    FunctionExpression: (node) => onFunction(node as unknown as AnyNode),
    ArrowFunctionExpression: (node) => onFunction(node as unknown as AnyNode),
    'Program:exit': (node) => {
      if (isPage) onPage(node as unknown as AnyNode);
    },
  };
}
