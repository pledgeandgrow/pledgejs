/**
 * ROADMAP-2 goal 139: lint fixtures for `pledge/no-unvalidated-input`. Each
 * input — params, search (query / url.searchParams), body, headers, cookies —
 * has a failing fixture (the same read is a type error in
 * typetests/untrusted-request.typetest.ts) and a passing one that goes
 * through `validate()`.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import plugin from './index';

function lint(code: string, filename = 'app/api/items/route.ts') {
  const linter = new Linter();
  return linter.verify(
    code,
    [
      {
        files: ['**/*.ts', '**/*.tsx'],
        languageOptions: { parser: tseslint.parser as never },
        plugins: { pledge: plugin as never },
        rules: { 'pledge/no-unvalidated-input': 'error' },
      },
    ],
    { filename },
  );
}

const HEADER = `import { validate, type PledgeRequest, type UntrustedRequest } from 'pledgestack/server';
import { defineApiRoute } from 'pledgestack-api';
declare const schema: (v: unknown) => v is Record<string, string>;
`;

const INPUTS = [
  { input: 'params', raw: 'req.params.id', boxed: 'req.input.params.id' },
  { input: 'query', raw: 'req.query.page', boxed: 'req.input.query.page' },
  { input: 'body', raw: 'req.body', boxed: 'req.input.body.name' },
  { input: 'headers', raw: "req.headers['x-tenant']", boxed: "req.input.headers['x-tenant']" },
  { input: 'cookies', raw: 'req.cookies.sid', boxed: 'req.input.cookies.sid' },
] as const;

describe('pledge/no-unvalidated-input (goal 139)', () => {
  for (const { input, raw, boxed } of INPUTS) {
    describe(input, () => {
      it(`reports the raw read ${raw} in a PledgeRequest handler`, () => {
        const msgs = lint(`${HEADER}export async function GET(req: PledgeRequest) { return String(${raw}); }`);
        expect(msgs.map((m) => m.ruleId)).toEqual(['pledge/no-unvalidated-input']);
        expect(msgs[0].message).toContain(`req.input.${input}`);
      });

      it(`reports destructuring ${input} from the request and in the parameter`, () => {
        const fromReq = lint(`${HEADER}export function POST(req: PledgeRequest) { const { ${input} } = req; return ${input}; }`);
        expect(fromReq).toHaveLength(1);
        const inParam = lint(`${HEADER}export function POST({ ${input} }: PledgeRequest) { return ${input}; }`);
        expect(inParam).toHaveLength(1);
      });

      it(`reports reading inside the Untrusted box: ${boxed}`, () => {
        const msgs = lint(`${HEADER}export function GET(req: UntrustedRequest) { return ${boxed}; }`);
        expect(msgs).toHaveLength(1);
        expect(msgs[0].message).toContain('Untrusted');
        // the non-null form (`req.input!.x.y` on a PledgeRequest) too
        const bang = lint(`${HEADER}export function GET(req: PledgeRequest) { return ${boxed.replace('req.input', 'req.input!')}; }`);
        expect(bang).toHaveLength(1);
      });

      it(`reports the raw read in a defineApiRoute handler without an annotation`, () => {
        const msgs = lint(`${HEADER}export const GET = defineApiRoute((req) => ({ status: 200, headers: {}, body: String(${raw}) }));`);
        expect(msgs).toHaveLength(1);
      });

      it(`accepts validate(schema, req.input.${input})`, () => {
        expect(lint(`${HEADER}export function GET(req: UntrustedRequest) { const v = validate(schema, req.input.${input}); return v; }`)).toEqual([]);
        expect(lint(`${HEADER}export function GET(req: PledgeRequest) { return validate(schema, req.input!.${input}); }`)).toEqual([]);
        expect(lint(`${HEADER}export const GET = defineApiRoute((_req, valid) => ({ status: 200, headers: {}, body: JSON.stringify(valid.${input}) }), { validate: { ${input}: schema } });`)).toEqual([]);
      });
    });
  }

  it('reports raw search params through req.url.searchParams', () => {
    const msgs = lint(`${HEADER}export function GET(req: PledgeRequest) { return req.url.searchParams.get('q'); }`);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].message).toContain('search params');
    expect(lint(`${HEADER}export function GET(req: PledgeRequest) { return req.url.pathname; }`)).toEqual([]);
  });

  it('leaves functions that do not take a framework request alone', () => {
    // A web Request (route handlers may take one) and untyped helpers are out of scope.
    expect(lint(`export async function POST(request: Request) { return request.headers.get('x'); }`)).toEqual([]);
    expect(lint(`function f(o: { params: string }) { return o.params; }`)).toEqual([]);
    expect(lint(`${HEADER}export function GET(req: PledgeRequest) { return req.method + req.ip; }`)).toEqual([]);
  });

  it('agrees with the types: every request read the typetest expects to fail is a lint error', () => {
    const file = new URL('../../../typetests/untrusted-request.typetest.ts', import.meta.url);
    const source = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const lines = source.split('\n');
    // Lines under `// @ts-expect-error` that read from the request (the one
    // that only assigns a box to a typed variable is a type-only check).
    const expected = lines
      .map((l, i) => ({ l, line: i + 1 }))
      .filter(({ line }) => lines[line - 2]?.trim().startsWith('// @ts-expect-error'))
      .filter(({ l }) => /\breq\./.test(l) && !/: Str =/.test(l))
      .map(({ line }) => line);
    expect(expected.length).toBeGreaterThanOrEqual(16);
    const reported = [...new Set(lint(source, 'typetests/untrusted-request.typetest.ts').map((m) => m.line))];
    expect(reported.sort((a, b) => a - b)).toEqual(expected);
  });
});
