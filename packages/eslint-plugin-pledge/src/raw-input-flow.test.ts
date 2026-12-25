/** ROADMAP-5 goal 526: unchecked input in web `Request` handlers, pages and request helpers. */
import { describe, expect, it } from 'vitest';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import plugin from './index';

function lint(code: string, filename = 'app/api/items/route.ts'): string[] {
  const messages = new Linter().verify(
    code,
    [{ files: ['**/*.{ts,tsx}'], languageOptions: { parser: tseslint.parser as never } }, ...plugin.configs.recommended],
    { filename },
  );
  expect(messages.filter((m) => m.fatal)).toEqual([]);
  return messages.map((m) => m.message);
}

const page = (code: string) => lint(code, 'app/orders/[id]/page.tsx');

describe('route handlers with a web Request', () => {
  it.each([
    ['a form field', "export async function POST(request: Request) { const form = await request.formData(); return save(form.get('id')); }", 'formData()'],
    ['an untyped handler', 'export async function POST(request) { return save(await request.json()); }', 'json()'],
    ['a wrapped handler', "export const POST = guard(async (request) => { const id = (await request.clone().formData()).get('id'); return save(id); });", 'formData()'],
    ['a caught form', "export const POST = async (request: Request) => { const id = (await request.formData().catch(() => null))?.get('id'); return save(id); };", 'formData()'],
    ['destructured json', 'export async function POST(request: Request) { const { id } = await request.json(); return save(id); }', 'json()'],
    ['a late assignment', 'export async function POST(request: Request) { let body; try { body = await request.json(); } catch { return bad(); } return save(body.id); }', 'json()'],
    ['a helper', 'const read = (request: Request) => request.json();', 'json()'],
    ['parsed text', 'export async function POST(request: Request) { const text = await request.text(); return save(JSON.parse(text)); }', 'text()'],
    ['searchParams', "export function GET(request: Request) { return list(new URL(request.url).searchParams.get('q')); }", 'searchParams'],
    ['searchParams of a url variable', "export function GET(request: Request) { const url = new URL(request.url); return list(url.searchParams.get('q')); }", 'searchParams'],
    ['destructured searchParams', "export function GET(request: Request) { const { searchParams } = new URL(request.url); return list(searchParams.get('q')); }", 'searchParams'],
    ['one checked use and one raw use', 'export async function POST(request: Request) { const body = await request.json(); Item.parse(body); return save(body); }', 'json()'],
    ['JSON.parse is no schema', 'export async function POST(request: Request) { return save(JSON.parse(await request.json())); }', 'json()'],
  ])('reports %s', (_name, code, what) => {
    const messages = lint(code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(what);
  });

  it.each([
    ['parseForm', 'export async function POST(request: Request) { const r = Item.parseForm(await request.formData()); return save(r); }'],
    ['a form variable', 'export async function POST(request: Request) { const form = await request.formData().catch(() => null); if (!form) return bad(); return save(Item.parseForm(form)); }'],
    ['json in a try', 'export async function POST(request: Request) { let body: unknown; try { body = await request.json(); } catch { return bad(); } return save(Item.parse(body)); }'],
    ['validate()', 'export async function POST(request: Request) { return save(validate(Item, untrusted(await request.json()))); }'],
    ['one field', "export async function POST(request: Request) { return save(validate(Id, untrusted((await request.formData()).get('id')))); }"],
    ['searchParams', 'export function GET(request: Request) { const url = new URL(request.url); return list(Params.validate(url.searchParams), url.pathname); }'],
    ['searchParams as an object', 'export function GET(request: Request) { return list(Zod.parse(Object.fromEntries(new URL(request.url).searchParams))); }'],
    ['a signed raw body', 'export async function POST(request: Request) { const text = await request.text(); if (!verify(text)) return bad(); return save(Event.parse(JSON.parse(text))); }'],
    ['a response of another server', "export async function GET() { const res = await fetch('https://api.example.com/'); return save(await res.json()); }"],
  ])('accepts %s', (_name, code) => {
    expect(lint(code)).toEqual([]);
  });
});

describe('pages', () => {
  it.each([
    ['searchParams', 'export default async function Page({ searchParams }: { searchParams: Record<string, string> }) { return <p>{searchParams.q}</p>; }', 'searchParams'],
    ['params', 'export default function Page({ params }) { return <p>{find(params.id)}</p>; }', 'params'],
    ['nested params', 'export default function Page({ params: { id } }) { return <p>{id}</p>; }', 'params'],
    ['props', 'export default function Page(props) { return <p>{props.params.id}</p>; }', 'params'],
    ['a separate export', 'const Page = ({ params }) => <p>{params.id}</p>; export default Page;', 'params'],
    ['generateMetadata', 'export function generateMetadata(params: { slug: string }) { return { title: params.slug }; }', 'params'],
    ['the other part', 'export const input = { params: Id }; export default function Page({ params, searchParams }) { return <p>{params.id}{searchParams.q}</p>; }', 'searchParams'],
  ])('reports %s without a schema', (_name, code, what) => {
    const messages = page(code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(`export const input = { ${what}: Schema }`);
  });

  it.each([
    ['an input export', 'export const input = { params: Id, searchParams: Q }; export function generateMetadata(params) { return { title: params.id }; } export default function Page({ params, searchParams }) { return <p>{params.id}{searchParams.q}</p>; }'],
    ['a schema in the page', 'export default function Page({ searchParams }) { const state = Table.parse(searchParams ?? {}); return <p>{state.page}</p>; }'],
    ['definePage', "export default definePage('/', { component: ({ params }) => <p>{params.id}</p> });"],
  ])('accepts %s', (_name, code) => {
    expect(page(code)).toEqual([]);
  });

  it('leaves other components alone', () => {
    expect(lint('export default function Card({ params }) { return <p>{params.id}</p>; }', 'app/card.tsx')).toEqual([]);
  });
});

describe('request helpers', () => {
  const from = "import { cookies, headers, params, searchParams, untrustedInput } from 'pledgestack/server';\n";
  it.each([['cookies', 'cookies'], ['headers', 'headers'], ['params', 'params'], ['searchParams', 'query']])('reports %s()', (helper, input) => {
    const messages = lint(`${from}export async function theme() { return (await ${helper}()).theme; }`, 'app/lib/theme.ts');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(`untrustedInput().${input}`);
  });

  it('accepts setters, checked reads and other functions of that name', () => {
    expect(lint(`${from}export const set = () => cookies((jar) => jar.set('a', '1'));`)).toEqual([]);
    expect(lint(`${from}export const read = () => validate(Theme, untrustedInput().cookies);`)).toEqual([]);
    expect(lint("import { cookies } from './jar'; export const read = () => cookies();")).toEqual([]);
    expect(lint(`${from}export const read = (cookies: () => string) => cookies();`)).toEqual([]);
  });
});
