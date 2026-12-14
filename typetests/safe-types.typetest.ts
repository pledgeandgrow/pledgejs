/**
 * Compile-fail tests for the typed sinks. Checked by `pnpm typecheck`
 * (scripts/typecheck-workspace.mjs → typetests/tsconfig.json). Each
 * `@ts-expect-error` asserts that a raw value reaching a sink is a type
 * error; if a sink ever starts accepting a plain string, the directive goes
 * unused and tsc fails with TS2578.
 */
import {
  html,
  unsafeHtml,
  safeUrl,
  sql,
  unsafeSql,
  safePath,
  untrusted,
  validate,
  requestInput,
  type SafeHtml,
  type SafePath,
  type SqlQuery,
  type Untrusted,
} from 'pledgestack-shared';
import { PledgeResponse, redirect, untrustedInput, type DatabaseAdapter } from 'pledgestack-server';
import { html as htmlResponse, redirect as redirectResponse, defineApiRoute } from 'pledgestack-api';
import { defineRouteGuard } from 'pledgestack-core';

declare const userInput: string;
declare const db: Required<Pick<DatabaseAdapter, 'query'>>;
declare function readContained(p: SafePath): void;

// ── Goal 34: SafeHtml ───────────────────────────────────────────────────
PledgeResponse.html(html`<p>${userInput}</p>`);
PledgeResponse.html(unsafeHtml('<b>static</b>', 'static markup'));
htmlResponse(html`<p>${userInput}</p>`);
// @ts-expect-error -- a raw string is not SafeHtml
PledgeResponse.html(userInput);
// @ts-expect-error -- a string literal is not SafeHtml either
PledgeResponse.html('<p>hi</p>');
// @ts-expect-error -- pledgestack-api html() takes SafeHtml only
htmlResponse(`<p>${userInput}</p>`);
// @ts-expect-error -- SafeHtml cannot be forged from a plain object
const forged: SafeHtml = { value: '<x>', toString: () => '<x>' };
void forged;

// ── Goal 35: SafeUrl ────────────────────────────────────────────────────
PledgeResponse.redirect('/dashboard');
PledgeResponse.redirect(safeUrl(userInput, { base: 'https://app.example.com' }));
redirectResponse('/login');
// @ts-expect-error -- a request-derived string must go through safeUrl()
PledgeResponse.redirect(userInput);
// @ts-expect-error -- absolute string literals are not same-origin paths
PledgeResponse.redirect('https://evil.example');
// @ts-expect-error -- server-utils redirect() refuses raw strings
redirect(userInput);
// @ts-expect-error -- pledgestack-api redirect() refuses raw strings
redirectResponse(userInput);
// @ts-expect-error -- guard redirect targets are typed too
defineRouteGuard(() => null, { redirectTo: userInput });

// ── Goal 36: sql ────────────────────────────────────────────────────────
void db.query(sql`select * from users where id = ${userInput}`);
void db.query(unsafeSql('select 1', 'constant probe'));
// @ts-expect-error -- string concatenation into SQL is a type error
void db.query('select * from users where id = ' + userInput);
// @ts-expect-error -- template strings without the sql tag too
void db.query(`select * from users where id = ${userInput}`);
// @ts-expect-error -- a compiled { text, values } is not a SqlQuery
const notQuery: SqlQuery = { text: 'select 1', values: [] };
void notQuery;

// ── Goal 37: SafePath ───────────────────────────────────────────────────
readContained(safePath('/srv/app/public', userInput));
// @ts-expect-error -- a raw path string is not a SafePath
readContained(userInput);

// ── Goal 40: Untrusted<T> ───────────────────────────────────────────────
const input = requestInput({ params: { id: '1' }, query: {}, headers: {}, cookies: {}, body: undefined });
const params: Untrusted<Record<string, string>> = input.params;
const ok: { id: string } = validate((v): v is { id: string } => typeof v === 'object' && v !== null, params);
void ok;
// @ts-expect-error -- untrusted params cannot be read without validate()
void params.id;
// @ts-expect-error -- nor used as a plain record
const raw: Record<string, string> = input.query;
void raw;
// @ts-expect-error -- validate() wants an Untrusted value, not a bare string
validate((v): v is string => typeof v === 'string', userInput);
void untrusted(userInput);
// @ts-expect-error -- the request-context accessor is Untrusted too
void untrustedInput().params.id;

// defineApiRoute({ validate }) hands the handler typed, validated values.
defineApiRoute(
  (_req, valid) => {
    const id: number = valid.params.id;
    const name: string = valid.body.name;
    // @ts-expect-error -- inputs without a declared schema are not on `valid`
    void valid.query;
    // @ts-expect-error -- the validated type is exact (id is a number)
    const wrong: string = valid.params.id;
    void id; void name; void wrong;
    return { status: 200, headers: {}, body: '' };
  },
  {
    validate: {
      params: { safeParse: (v: unknown) => ({ success: true as const, data: { id: Number(v) } }) },
      body: (v: unknown): v is { name: string } => typeof v === 'object' && v !== null,
    },
  },
);
