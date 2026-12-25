import type { Rule, Scope } from 'eslint';
import { RAW_FLOW_MESSAGES, rawInputFlow } from './raw-input-flow';

/**
 * ROADMAP-2 goal 139: `pledge/no-unvalidated-input`.
 *
 * A handler's request inputs — route params, search params, body, headers
 * and cookies — are untrusted until a schema validates them. The types say
 * so for `UntrustedRequest` (the raw fields do not exist) and for
 * `req.input.*` (`Untrusted<T>` boxes cannot be read). This rule reports the
 * same reads where the types cannot: handlers typed with the looser
 * `PledgeRequest`, whose raw fields are only `@deprecated`.
 *
 * A request is any first parameter annotated `PledgeRequest` or
 * `UntrustedRequest`, and the first parameter of a `defineApiRoute(...)`
 * handler. Reported:
 *  - `req.params`, `req.query`, `req.body`, `req.headers`, `req.cookies`
 *    (and destructuring them, in the parameter or from `req`);
 *  - `req.url.searchParams` (raw search params);
 *  - a property read on an untrusted box: `req.input.params.id`.
 * Passing `req.input.params` to `validate(schema, …)` is the way in.
 *
 * Handlers of a web `Request`, pages and the request helpers are followed in
 * `raw-input-flow.ts`.
 */

const RAW_INPUTS = new Set(['params', 'query', 'body', 'headers', 'cookies']);
const REQUEST_TYPES = new Set(['PledgeRequest', 'UntrustedRequest']);

const LABEL: Record<string, string> = {
  params: 'route params',
  query: 'search params',
  body: 'request body',
  headers: 'request headers',
  cookies: 'request cookies',
};

type AnyNode = { type: string; parent?: AnyNode; [k: string]: unknown };

/** Skips `x!` and `(x)`-style wrappers to the node that uses the value. */
function usingParent(node: AnyNode): { node: AnyNode; parent: AnyNode | undefined } {
  let cur = node;
  let parent = cur.parent;
  while (parent && (parent.type === 'TSNonNullExpression' || parent.type === 'ChainExpression' || parent.type === 'TSAsExpression' && (parent as { expression?: unknown }).expression === cur)) {
    cur = parent;
    parent = cur.parent;
  }
  return { node: cur, parent };
}

/** Static property name of a member expression (`a.b` or `a['b']`), else undefined. */
function propName(member: AnyNode): string | undefined {
  const prop = member.property as AnyNode | undefined;
  if (!prop) return undefined;
  if (!member.computed && prop.type === 'Identifier') return prop.name as string;
  if (member.computed && prop.type === 'Literal' && typeof prop.value === 'string') return prop.value;
  return undefined;
}

function isMemberOf(parent: AnyNode | undefined, objectNode: AnyNode): boolean {
  return !!parent && parent.type === 'MemberExpression' && parent.object === objectNode;
}

function typeNameOf(param: AnyNode): string | undefined {
  const ann = (param.typeAnnotation as AnyNode | undefined)?.typeAnnotation as AnyNode | undefined;
  if (!ann || ann.type !== 'TSTypeReference') return undefined;
  const name = ann.typeName as AnyNode;
  if (name.type === 'Identifier') return name.name as string;
  if (name.type === 'TSQualifiedName') return (name.right as AnyNode).name as string;
  return undefined;
}

function isDefineApiRouteHandler(fn: AnyNode): boolean {
  const call = fn.parent;
  if (!call || call.type !== 'CallExpression' || (call.arguments as AnyNode[])[0] !== fn) return false;
  const callee = call.callee as AnyNode;
  const name = callee.type === 'Identifier' ? callee.name : callee.type === 'MemberExpression' ? propName(callee) : undefined;
  return name === 'defineApiRoute';
}

export const noUnvalidatedInput: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow reading request inputs (params, search, body, headers, cookies) without validate()' },
    messages: {
      ...RAW_FLOW_MESSAGES,
      raw: 'Reading the raw {{what}} (`{{expr}}`) skips validation — use `validate(schema, req.input.{{input}})` or `defineApiRoute(handler, { validate: { {{input}} } })`.',
      untrusted: '`{{expr}}` reads an Untrusted value — pass `req.input.{{input}}` through `validate(schema, …)` first.',
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    function reportDestructure(pattern: AnyNode, reqName: string) {
      for (const p of (pattern.properties as AnyNode[]) ?? []) {
        if (p.type !== 'Property') continue;
        const key = p.key as AnyNode;
        const name = !p.computed && key.type === 'Identifier' ? key.name as string : key.type === 'Literal' ? String(key.value) : undefined;
        if (name && RAW_INPUTS.has(name)) {
          context.report({ node: p as never, messageId: 'raw', data: { what: LABEL[name], expr: `${reqName}.${name}`, input: name } });
        }
      }
    }

    function checkReference(ref: Scope.Reference, reqName: string) {
      const id = ref.identifier as unknown as AnyNode;
      const { node: used, parent } = usingParent(id);
      // const { params } = req
      if (parent && parent.type === 'VariableDeclarator' && parent.init === used && (parent.id as AnyNode).type === 'ObjectPattern') {
        reportDestructure(parent.id as AnyNode, reqName);
        return;
      }
      if (!isMemberOf(parent, used)) return;
      const first = propName(parent as AnyNode);
      if (!first) return;
      if (RAW_INPUTS.has(first)) {
        context.report({ node: parent as never, messageId: 'raw', data: { what: LABEL[first], expr: `${reqName}.${first}`, input: first } });
        return;
      }
      if (first === 'url') {
        const { node: urlNode, parent: p2 } = usingParent(parent as AnyNode);
        if (isMemberOf(p2, urlNode) && propName(p2 as AnyNode) === 'searchParams') {
          context.report({ node: p2 as never, messageId: 'raw', data: { what: LABEL.query, expr: `${reqName}.url.searchParams`, input: 'query' } });
        }
        return;
      }
      if (first === 'input') {
        // req.input.<box>.<prop> — reading inside an Untrusted box.
        const { node: inputNode, parent: p2 } = usingParent(parent as AnyNode);
        if (!isMemberOf(p2, inputNode)) {
          // const { params } = req.input  → fine (still boxed)
          return;
        }
        const box = propName(p2 as AnyNode);
        if (!box || !RAW_INPUTS.has(box)) return;
        const { node: boxNode, parent: p3 } = usingParent(p2 as AnyNode);
        if (isMemberOf(p3, boxNode)) {
          const prop = propName(p3 as AnyNode) ?? '[…]';
          context.report({ node: p3 as never, messageId: 'untrusted', data: { expr: `${reqName}.input.${box}.${prop}`, input: box } });
        } else if (p3 && p3.type === 'VariableDeclarator' && p3.init === boxNode && (p3.id as AnyNode).type === 'ObjectPattern') {
          context.report({ node: p3 as never, messageId: 'untrusted', data: { expr: `{ … } = ${reqName}.input.${box}`, input: box } });
        }
      }
    }

    function onFunction(fn: AnyNode) {
      const param = (fn.params as AnyNode[])[0];
      if (!param) return;
      const typed = REQUEST_TYPES.has(typeNameOf(param) ?? '');
      if (!typed && !isDefineApiRouteHandler(fn)) return;
      if (param.type === 'ObjectPattern') {
        reportDestructure(param, 'req');
        return;
      }
      if (param.type !== 'Identifier') return;
      const variable = sourceCode.getDeclaredVariables(fn as never).find((v) => v.name === param.name);
      if (!variable) return;
      for (const ref of variable.references) checkReference(ref, param.name as string);
    }

    const flow = rawInputFlow(context);
    const both = (follow: unknown) => (node: unknown) => {
      onFunction(node as AnyNode);
      (follow as (n: unknown) => void)(node);
    };
    return {
      ...flow,
      FunctionDeclaration: both(flow.FunctionDeclaration),
      FunctionExpression: both(flow.FunctionExpression),
      ArrowFunctionExpression: both(flow.ArrowFunctionExpression),
    };
  },
};
