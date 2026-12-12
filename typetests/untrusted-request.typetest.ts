/**
 * ROADMAP-2 goal 139: `Untrusted<T>` at the type level. Every request input a
 * handler can read — params, search (query), body, headers and cookies — is
 * a type error until a schema validates it. The same reads are reported by
 * the `pledge/no-unvalidated-input` lint rule (fixtures in
 * packages/eslint-plugin-pledge/src/untrusted-input-lint.test.ts, one case
 * per line below).
 */
import { validate, type PledgeRequest, type UntrustedRequest } from 'pledgestack-shared';
import { defineApiRoute } from 'pledgestack-api';

type Str = Record<string, string>;
const isRecord = (v: unknown): v is Str => typeof v === 'object' && v !== null;
const isBody = (v: unknown): v is { name: string } => typeof v === 'object' && v !== null && typeof (v as { name?: unknown }).name === 'string';

// ── A handler typed with UntrustedRequest: the raw fields do not exist ────
export function handler(req: UntrustedRequest): string {
  // @ts-expect-error -- params: no raw field
  void req.params;
  // @ts-expect-error -- search: no raw query field
  void req.query;
  // @ts-expect-error -- body: no raw field
  void req.body;
  // @ts-expect-error -- headers: no raw field
  void req.headers;
  // @ts-expect-error -- cookies: no raw field
  void req.cookies;

  // ...and the Untrusted boxes cannot be read either.
  // @ts-expect-error -- params are Untrusted
  void req.input.params.id;
  // @ts-expect-error -- search params are Untrusted
  void req.input.query.page;
  // @ts-expect-error -- the body is Untrusted
  void req.input.body.name;
  // @ts-expect-error -- headers are Untrusted
  void req.input.headers['x-tenant'];
  // @ts-expect-error -- cookies are Untrusted
  void req.input.cookies.sid;
  // @ts-expect-error -- an Untrusted box is not a plain record
  const asRecord: Str = req.input.cookies;
  void asRecord;

  // validate() is the way in, and it types the result.
  const params: Str = validate(isRecord, req.input.params);
  const query: Str = validate(isRecord, req.input.query);
  const body: { name: string } = validate(isBody, req.input.body);
  const headers: Str = validate(isRecord, req.input.headers);
  const cookies: Str = validate(isRecord, req.input.cookies);
  return params.id + query.page + body.name + headers['x-tenant'] + cookies.sid;
}

// A PledgeRequest is accepted where an UntrustedRequest is wanted once it
// carries `input` (the request handler always sets it).
declare const pledgeReq: PledgeRequest & { input: NonNullable<PledgeRequest['input']> };
handler(pledgeReq);

// ── defineApiRoute({ validate }): five schemas, five typed values ─────────
defineApiRoute(
  (req, valid) => {
    const id: string = valid.params.id;
    const page: string = valid.query.page;
    const name: string = valid.body.name;
    const tenant: string = valid.headers['x-tenant'];
    const sid: string = valid.cookies.sid;
    // @ts-expect-error -- the validated handler's request has no raw params
    void req.params;
    // @ts-expect-error -- nor raw search params
    void req.query;
    // @ts-expect-error -- nor a raw body
    void req.body;
    // @ts-expect-error -- nor raw headers
    void req.headers;
    // @ts-expect-error -- nor raw cookies
    void req.cookies;
    // @ts-expect-error -- and its input stays Untrusted
    void req.input.body.name;
    void id; void page; void name; void tenant; void sid;
    return { status: 200, headers: {}, body: '' };
  },
  {
    validate: {
      params: isRecord,
      query: isRecord,
      body: isBody,
      headers: isRecord,
      cookies: isRecord,
    },
  },
);
