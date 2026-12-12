/**
 * SSO provisioning with SCIM 2.0 (ROADMAP-2 goal 179): an identity
 * provider (Entra ID, Okta, OneLogin…) creates, updates, deactivates and
 * deletes an enterprise customer's users and groups in the app.
 *
 * Implements the parts of RFC 7643 (core schema) and RFC 7644 (protocol)
 * that provisioning clients use:
 * - `/Users` and `/Groups`: list with `filter`, `startIndex`, `count`,
 *   `attributes` / `excludedAttributes`; get; create; replace (PUT);
 *   PATCH (`add`, `replace`, `remove`, with value paths such as
 *   `emails[type eq "work"].value` and `members[value eq "…"]`); delete.
 * - Filters: `eq ne co sw ew pr gt ge lt le`, `and`, `or`, `not`,
 *   parentheses and `attr[filter]` groups, case-insensitive attribute names.
 * - `/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` discovery.
 * - SCIM error responses (`scimType` uniqueness, invalidFilter, …), `meta`
 *   with `version` ETags and `Location`, `application/scim+json`.
 *
 * Security: each tenant has its own bearer token(s), stored as SHA-256
 * hashes and compared in constant time; a token only ever sees its own
 * tenant's resources. Passwords are write-only and never returned (and
 * not stored here). Request bodies are capped. Hooks (`onUser`, `onGroup`)
 * let the app mirror changes, e.g. revoke sessions when `active` turns false.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const SCIM_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const SCIM_ENTERPRISE_USER = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
export const SCIM_LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const SCIM_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const SCIM_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';

type Json = Record<string, unknown>;

export interface ScimResource {
  id: string;
  /** Resource attributes as SCIM JSON (no `id`, `meta` or `schemas`). */
  data: Json;
  created: number;
  lastModified: number;
  version: number;
}

/** Per-tenant storage of SCIM users and groups. Implement with a table for production. */
export interface ScimStore {
  list(tenantId: string, type: 'User' | 'Group'): Promise<ScimResource[]>;
  get(tenantId: string, type: 'User' | 'Group', id: string): Promise<ScimResource | undefined>;
  put(tenantId: string, type: 'User' | 'Group', resource: ScimResource): Promise<void>;
  remove(tenantId: string, type: 'User' | 'Group', id: string): Promise<boolean>;
}

export function memoryScimStore(): ScimStore {
  const rows = new Map<string, ScimResource>();
  const key = (t: string, type: string, id: string) => `${t}\u0000${type}\u0000${id}`;
  const clone = (r: ScimResource): ScimResource => ({ ...r, data: structuredClone(r.data) });
  return {
    async list(t, type) {
      const prefix = `${t}\u0000${type}\u0000`;
      return [...rows.entries()].filter(([k]) => k.startsWith(prefix)).map(([, r]) => clone(r)).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
    },
    async get(t, type, id) { const r = rows.get(key(t, type, id)); return r ? clone(r) : undefined; },
    async put(t, type, r) { rows.set(key(t, type, r.id), clone(r)); },
    async remove(t, type, id) { return rows.delete(key(t, type, id)); },
  };
}

export class ScimError extends Error {
  constructor(readonly status: number, message: string, readonly scimType?: string) {
    super(message);
    this.name = 'ScimError';
  }
}

// ── Filters (RFC 7644 §3.4.2.2) ────────────────────────────────────────────

export type ScimFilter =
  | { op: 'and' | 'or'; left: ScimFilter; right: ScimFilter }
  | { op: 'not'; filter: ScimFilter }
  | { op: 'pr'; path: string }
  | { op: 'eq' | 'ne' | 'co' | 'sw' | 'ew' | 'gt' | 'ge' | 'lt' | 'le'; path: string; value: string | number | boolean | null }
  | { op: 'group'; path: string; filter: ScimFilter };

const COMPARE_OPS = new Set(['eq', 'ne', 'co', 'sw', 'ew', 'gt', 'ge', 'lt', 'le']);
const ATTR_RE = /^(?:urn:[A-Za-z0-9:._-]+:)?[A-Za-z$][\w$-]*(?:\.[A-Za-z$][\w$-]*)?/;

/** Parses a SCIM filter; throws `ScimError(400, invalidFilter)`. */
export function parseScimFilter(input: string): ScimFilter {
  if (input.length > 2000) throw new ScimError(400, 'filter is too long', 'invalidFilter');
  let i = 0;
  const bad = (msg: string): never => { throw new ScimError(400, `invalid filter: ${msg}`, 'invalidFilter'); };
  const ws = () => { while (input[i] === ' ') i++; };
  const word = (): string => {
    ws();
    const m = /^[A-Za-z]+/.exec(input.slice(i));
    return m ? m[0] : '';
  };
  const attrPath = (): string => {
    ws();
    const m = ATTR_RE.exec(input.slice(i));
    if (!m) bad(`expected an attribute at ${i}`);
    i += m![0].length;
    return m![0];
  };
  const value = (): string | number | boolean | null => {
    ws();
    if (input[i] === '"') {
      let s = '';
      i++;
      while (i < input.length && input[i] !== '"') {
        if (input[i] === '\\') { i++; if (i >= input.length) break; }
        s += input[i++];
      }
      if (input[i] !== '"') bad('unterminated string');
      i++;
      return s;
    }
    const m = /^(true|false|null|-?\d+(?:\.\d+)?)/i.exec(input.slice(i));
    if (!m) bad(`expected a value at ${i}`);
    i += m![0].length;
    const v = m![0].toLowerCase();
    return v === 'true' ? true : v === 'false' ? false : v === 'null' ? null : Number(v);
  };
  let depth = 0;
  const primary = (): ScimFilter => {
    ws();
    if (++depth > 32) bad('nested too deeply');
    try {
      if (input[i] === '(') {
        i++;
        const f = or();
        ws();
        if (input[i] !== ')') bad('missing )');
        i++;
        return f;
      }
      const w = word();
      if (w.toLowerCase() === 'not' && /^\s*\(/.test(input.slice(i + 3))) {
        i += 3;
        ws();
        i++;
        const f = or();
        ws();
        if (input[i] !== ')') bad('missing )');
        i++;
        return { op: 'not', filter: f };
      }
      const path = attrPath();
      if (input[i] === '[') {
        i++;
        const inner = or();
        ws();
        if (input[i] !== ']') bad('missing ]');
        i++;
        return { op: 'group', path, filter: inner };
      }
      const op = word().toLowerCase();
      i += op.length;
      if (op === 'pr') return { op: 'pr', path };
      if (!COMPARE_OPS.has(op)) bad(`unknown operator "${op}"`);
      return { op: op as 'eq', path, value: value() };
    } finally {
      depth--;
    }
  };
  const and = (): ScimFilter => {
    let left = primary();
    for (;;) {
      const save = i;
      if (word().toLowerCase() === 'and') { i += 3; left = { op: 'and', left, right: primary() }; } else { i = save; return left; }
    }
  };
  const or = (): ScimFilter => {
    let left = and();
    for (;;) {
      const save = i;
      if (word().toLowerCase() === 'or') { i += 2; left = { op: 'or', left, right: and() }; } else { i = save; return left; }
    }
  };
  const f = or();
  ws();
  if (i !== input.length) bad(`unexpected "${input.slice(i, i + 20)}"`);
  return f;
}

/** Strips a schema URN prefix: `urn:…:User:userName` → `userName`. */
function localPath(path: string): string {
  for (const urn of [SCIM_USER, SCIM_GROUP]) if (path.toLowerCase().startsWith(`${urn.toLowerCase()}:`)) return path.slice(urn.length + 1);
  return path;
}

function getCI(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  if (key.toLowerCase().startsWith('urn:')) {
    const k = Object.keys(obj).find((x) => x.toLowerCase() === key.toLowerCase());
    return k ? (obj as Json)[k] : undefined;
  }
  const k = Object.keys(obj).find((x) => x.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : (obj as Json)[k];
}

/** Values at `path` (multi-valued attributes flatten). */
function valuesAt(resource: Json, path: string): unknown[] {
  const p = localPath(path);
  const ext = /^(urn:[A-Za-z0-9:._-]+):(.+)$/.exec(p);
  const root = ext ? getCI(resource, ext[1]) : resource;
  const parts = (ext ? ext[2] : p).split('.');
  let current: unknown[] = [root];
  for (const part of parts) {
    current = current.flatMap((c) => {
      const v = Array.isArray(c) ? c.map((x) => getCI(x, part)) : [getCI(c, part)];
      return v.flatMap((x) => (Array.isArray(x) ? x : [x]));
    });
  }
  return current.filter((v) => v !== undefined && v !== null);
}

const CASE_EXACT = new Set(['id', 'externalid', 'value', '$ref', 'password']);

function compare(actual: unknown, op: string, expected: unknown, attr: string): boolean {
  const exact = CASE_EXACT.has(attr.toLowerCase());
  if (typeof actual === 'string' && typeof expected === 'string') {
    const a = exact ? actual : actual.toLowerCase();
    const e = exact ? expected : expected.toLowerCase();
    switch (op) {
      case 'eq': return a === e;
      case 'ne': return a !== e;
      case 'co': return a.includes(e);
      case 'sw': return a.startsWith(e);
      case 'ew': return a.endsWith(e);
      case 'gt': return a > e;
      case 'ge': return a >= e;
      case 'lt': return a < e;
      default: return a <= e;
    }
  }
  if (op === 'eq') return actual === expected;
  if (op === 'ne') return actual !== expected;
  if (typeof actual === 'number' && typeof expected === 'number') {
    return op === 'gt' ? actual > expected : op === 'ge' ? actual >= expected : op === 'lt' ? actual < expected : op === 'le' ? actual <= expected : false;
  }
  return false;
}

export function matchesScimFilter(resource: Json, f: ScimFilter): boolean {
  switch (f.op) {
    case 'and': return matchesScimFilter(resource, f.left) && matchesScimFilter(resource, f.right);
    case 'or': return matchesScimFilter(resource, f.left) || matchesScimFilter(resource, f.right);
    case 'not': return !matchesScimFilter(resource, f.filter);
    case 'pr': return valuesAt(resource, f.path).some((v) => v !== '' && !(Array.isArray(v) && v.length === 0));
    case 'group': {
      const items = valuesAt(resource, f.path);
      return items.some((item) => item && typeof item === 'object' && matchesScimFilter(item as Json, f.filter));
    }
    default: {
      const vals = valuesAt(resource, f.path);
      const attr = localPath(f.path).split('.').pop()!;
      if (f.op === 'ne') return vals.length === 0 || vals.every((v) => compare(v, 'ne', f.value, attr));
      return vals.some((v) => compare(v, f.op, f.value, attr));
    }
  }
}

// ── Server ─────────────────────────────────────────────────────────────────

export interface ScimEvent {
  tenantId: string;
  type: 'User' | 'Group';
  action: 'created' | 'updated' | 'deleted';
  id: string;
  resource?: Json;
}

export interface ScimServerOptions {
  store?: ScimStore;
  /** SHA-256 hex of each tenant's bearer token(s): `{ acme: ['9f86…'] }`. See `createScimToken`. */
  tokens: Record<string, readonly string[]> | ((tokenHash: string) => Promise<string | null>);
  /** Public base URL of the SCIM root, e.g. `https://app.example.com/scim/v2`. */
  baseUrl: string;
  /** Called after every change (mirror users into the app, revoke sessions when `active` is false). */
  onChange?: (event: ScimEvent) => Promise<void> | void;
  /** Max page size (default 200). */
  maxResults?: number;
  maxBodyBytes?: number;
  now?: () => number;
}

/** A new random SCIM token and the hash to store (`tokens: { tenant: [hash] }`). Show the token once. */
export function createScimToken(): { token: string; hash: string } {
  const token = `scim_${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashScimToken(token) };
}

export function hashScimToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

const USER_ATTRS = new Set(['username', 'name', 'displayname', 'nickname', 'profileurl', 'title', 'usertype', 'preferredlanguage', 'locale', 'timezone', 'active', 'password', 'emails', 'phonenumbers', 'ims', 'photos', 'addresses', 'groups', 'entitlements', 'roles', 'x509certificates', 'externalid', SCIM_ENTERPRISE_USER.toLowerCase()]);
const GROUP_ATTRS = new Set(['displayname', 'members', 'externalid']);
const READ_ONLY = new Set(['id', 'meta', 'groups']);

function canonicalKey(type: 'User' | 'Group', key: string): string | null {
  const lower = key.toLowerCase();
  if (type === 'User' && lower === SCIM_ENTERPRISE_USER.toLowerCase()) return SCIM_ENTERPRISE_USER;
  const known = type === 'User' ? USER_ATTRS : GROUP_ATTRS;
  if (!known.has(lower)) return null;
  const names: Record<string, string> = {
    username: 'userName', displayname: 'displayName', nickname: 'nickName', profileurl: 'profileUrl', usertype: 'userType', preferredlanguage: 'preferredLanguage',
    timezone: 'timezone', phonenumbers: 'phoneNumbers', x509certificates: 'x509Certificates', externalid: 'externalId',
  };
  return names[lower] ?? lower;
}

/** Validates and normalises incoming attributes (unknown attributes are rejected; read-only ones ignored). */
function sanitize(type: 'User' | 'Group', body: Json): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === 'schemas' || READ_ONLY.has(k.toLowerCase())) continue;
    const key = canonicalKey(type, k);
    if (!key) throw new ScimError(400, `unknown attribute "${k}"`, 'invalidSyntax');
    out[key] = v;
  }
  if (type === 'User') {
    if (typeof out.userName !== 'string' || !out.userName.trim() || out.userName.length > 256) throw new ScimError(400, 'userName is required', 'invalidValue');
    if (out.active !== undefined && typeof out.active !== 'boolean') {
      // Some IdPs send "True"/"False" strings.
      if (typeof out.active === 'string' && /^(true|false)$/i.test(out.active)) out.active = out.active.toLowerCase() === 'true';
      else throw new ScimError(400, 'active must be a boolean', 'invalidValue');
    }
    for (const multi of ['emails', 'phoneNumbers', 'addresses', 'roles', 'entitlements']) {
      if (out[multi] !== undefined && !Array.isArray(out[multi])) throw new ScimError(400, `${multi} must be an array`, 'invalidValue');
    }
    delete out.password; // write-only; the app sets passwords through its own flow (SSO users have none)
  } else {
    if (typeof out.displayName !== 'string' || !out.displayName.trim()) throw new ScimError(400, 'displayName is required', 'invalidValue');
    if (out.members !== undefined) {
      if (!Array.isArray(out.members)) throw new ScimError(400, 'members must be an array', 'invalidValue');
      out.members = (out.members as unknown[]).map((m) => {
        const value = (m as Json | null)?.value;
        if (typeof value !== 'string') throw new ScimError(400, 'each member needs a value (user id)', 'invalidValue');
        return { value };
      });
    }
  }
  return out;
}

function scimResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/scim+json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

function errorResponse(e: ScimError): Response {
  return scimResponse(e.status, { schemas: [SCIM_ERROR], status: String(e.status), ...(e.scimType ? { scimType: e.scimType } : {}), detail: e.message });
}

/** Applies a SCIM PATCH operation list to a resource's attributes. */
export function applyScimPatch(type: 'User' | 'Group', data: Json, body: Json): Json {
  const schemas = body.schemas;
  if (!Array.isArray(schemas) || !schemas.includes(SCIM_PATCH)) throw new ScimError(400, `PATCH body needs schemas: ["${SCIM_PATCH}"]`, 'invalidSyntax');
  const ops = body.Operations ?? body.operations;
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 1000) throw new ScimError(400, 'PATCH needs 1–1000 Operations', 'invalidSyntax');
  let out = structuredClone(data);
  for (const raw of ops) {
    const op = String((raw as Json).op ?? '').toLowerCase();
    const path = (raw as Json).path as string | undefined;
    const value = (raw as Json).value;
    if (!['add', 'replace', 'remove'].includes(op)) throw new ScimError(400, `unknown PATCH op "${String((raw as Json).op)}"`, 'invalidSyntax');
    if (!path) {
      if (op === 'remove') throw new ScimError(400, 'remove needs a path', 'noTarget');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ScimError(400, `${op} without a path needs an object value`, 'invalidValue');
      for (const [k, v] of Object.entries(value as Json)) {
        // Some IdPs echo read-only attributes in path-less replaces; they are ignored, not errors.
        if (['id', 'meta', 'schemas', 'groups'].includes(k.toLowerCase())) continue;
        out = setPath(type, out, k, v, op as 'add' | 'replace');
      }
      continue;
    }
    if (op === 'remove') out = removePath(type, out, path, value);
    else out = setPath(type, out, path, value, op as 'add' | 'replace');
  }
  return out;
}

interface ParsedPath { attr: string; filter?: ScimFilter; sub?: string }

function parsePath(type: 'User' | 'Group', path: string): ParsedPath {
  const local = localPath(path);
  const ext = new RegExp(`^${SCIM_ENTERPRISE_USER.replace(/[.:]/g, '\\$&')}:(.+)$`, 'i').exec(local);
  if (ext) return { attr: SCIM_ENTERPRISE_USER, sub: ext[1] };
  const m = /^([A-Za-z$][\w$-]*)(?:\[(.+)\])?(?:\.([A-Za-z$][\w$-]*))?$/.exec(local);
  if (!m) throw new ScimError(400, `invalid path "${path}"`, 'invalidPath');
  const attr = canonicalKey(type, m[1]);
  if (!attr) {
    if (READ_ONLY.has(m[1].toLowerCase())) throw new ScimError(400, `${m[1]} is read-only`, 'mutability');
    throw new ScimError(400, `unknown attribute "${m[1]}"`, 'invalidPath');
  }
  return { attr, ...(m[2] ? { filter: parseScimFilter(m[2]) } : {}), ...(m[3] ? { sub: m[3] } : {}) };
}

function setPath(type: 'User' | 'Group', data: Json, path: string, value: unknown, op: 'add' | 'replace'): Json {
  // Dotted path without a filter, e.g. "name.givenName" (also sent as a key in path-less ops).
  const dotted = /^([A-Za-z$][\w$-]*)\.([A-Za-z$][\w$-]*)$/.exec(localPath(path));
  const p = dotted && !path.includes('[') ? { attr: canonicalKey(type, dotted[1]) ?? '', sub: dotted[2] } as ParsedPath : parsePath(type, path);
  if (!p.attr) throw new ScimError(400, `unknown attribute in "${path}"`, 'invalidPath');
  if (p.attr === 'password') return data;
  const out = { ...data };
  if (p.filter) {
    const list = Array.isArray(out[p.attr]) ? [...(out[p.attr] as Json[])] : [];
    const hits = list.filter((item) => matchesScimFilter(item, p.filter!));
    if (hits.length === 0) {
      if (op === 'replace' && !p.sub) throw new ScimError(400, `no value matches "${path}"`, 'noTarget');
      // add/replace with a filter that matches nothing creates the item (Entra sends emails[type eq "work"].value).
      const seed: Json = {};
      const f = p.filter;
      if (f.op === 'eq') seed[localPath(f.path)] = f.value;
      if (p.sub) seed[p.sub] = value; else Object.assign(seed, value as Json);
      list.push(seed);
    } else {
      for (const h of hits) {
        const idx = list.indexOf(h);
        list[idx] = p.sub ? { ...h, [p.sub]: value } : { ...h, ...(value as Json) };
      }
    }
    out[p.attr] = list;
    return sanitizePartial(type, out);
  }
  if (p.sub) {
    const base = out[p.attr] && typeof out[p.attr] === 'object' ? { ...(out[p.attr] as Json) } : {};
    base[p.sub] = value;
    out[p.attr] = base;
    return sanitizePartial(type, out);
  }
  const current = out[p.attr];
  if (op === 'add' && Array.isArray(current)) {
    const incoming = Array.isArray(value) ? value : [value];
    if (p.attr === 'members') {
      const have = new Set((current as Json[]).map((m) => m.value));
      out[p.attr] = [...current, ...incoming.filter((m) => !have.has((m as Json).value))];
    } else {
      out[p.attr] = [...current, ...incoming];
    }
  } else if (op === 'add' && current && typeof current === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    out[p.attr] = { ...(current as Json), ...(value as Json) };
  } else {
    out[p.attr] = value;
  }
  return sanitizePartial(type, out);
}

function removePath(type: 'User' | 'Group', data: Json, path: string, value: unknown): Json {
  const p = parsePath(type, path);
  if (p.attr === 'userName' || (type === 'Group' && p.attr === 'displayName')) throw new ScimError(400, `${p.attr} is required and cannot be removed`, 'mutability');
  const out = { ...data };
  if (p.filter) {
    const list = Array.isArray(out[p.attr]) ? (out[p.attr] as Json[]) : [];
    out[p.attr] = p.sub
      ? list.map((item) => (matchesScimFilter(item, p.filter!) ? Object.fromEntries(Object.entries(item).filter(([k]) => k.toLowerCase() !== p.sub!.toLowerCase())) : item))
      : list.filter((item) => !matchesScimFilter(item, p.filter!));
    return out;
  }
  if (p.sub) {
    if (out[p.attr] && typeof out[p.attr] === 'object') out[p.attr] = Object.fromEntries(Object.entries(out[p.attr] as Json).filter(([k]) => k.toLowerCase() !== p.sub!.toLowerCase()));
    return out;
  }
  // Okta style: remove members with a value list instead of a filter.
  if (Array.isArray(value) && Array.isArray(out[p.attr])) {
    const drop = new Set(value.map((v) => (v as Json).value));
    out[p.attr] = (out[p.attr] as Json[]).filter((m) => !drop.has(m.value));
    return out;
  }
  delete out[p.attr];
  return out;
}

function sanitizePartial(type: 'User' | 'Group', data: Json): Json {
  return sanitize(type, data);
}

/** Applies `attributes` / `excludedAttributes` (id and schemas are always returned). */
function project(resource: Json, attributes: string | null, excluded: string | null): Json {
  const list = (s: string) => s.split(',').map((a) => localPath(a.trim()).split('.')[0].toLowerCase()).filter(Boolean);
  if (attributes) {
    const keep = new Set([...list(attributes), 'id', 'schemas']);
    return Object.fromEntries(Object.entries(resource).filter(([k]) => keep.has(k.toLowerCase())));
  }
  if (excluded) {
    const drop = new Set(list(excluded).filter((k) => k !== 'id' && k !== 'schemas'));
    return Object.fromEntries(Object.entries(resource).filter(([k]) => !drop.has(k.toLowerCase())));
  }
  return resource;
}

export function createScimServer(options: ScimServerOptions) {
  const store = options.store ?? memoryScimStore();
  const now = options.now ?? Date.now;
  const maxResults = options.maxResults ?? 200;
  const maxBody = options.maxBodyBytes ?? 1024 * 1024;
  const base = options.baseUrl.replace(/\/+$/, '');
  const basePath = new URL(base).pathname;

  async function authenticate(request: Request): Promise<string> {
    const header = request.headers.get('authorization') ?? '';
    const m = /^Bearer ([A-Za-z0-9._~+/=-]{16,512})$/.exec(header);
    if (!m) throw new ScimError(401, 'missing or malformed bearer token');
    const hash = hashScimToken(m[1]);
    if (typeof options.tokens === 'function') {
      const tenant = await options.tokens(hash);
      if (tenant) return tenant;
      throw new ScimError(401, 'invalid token');
    }
    const given = Buffer.from(hash, 'hex');
    let found: string | null = null;
    for (const [tenant, hashes] of Object.entries(options.tokens)) {
      for (const h of hashes) {
        const want = Buffer.from(h, 'hex');
        if (want.length === given.length && timingSafeEqual(want, given)) found ??= tenant;
      }
    }
    if (!found) throw new ScimError(401, 'invalid token');
    return found;
  }

  const location = (type: 'User' | 'Group', id: string) => `${base}/${type}s/${id}`;
  const etag = (r: ScimResource) => `W/"${r.version}"`;

  async function render(tenant: string, type: 'User' | 'Group', r: ScimResource): Promise<Json> {
    const out: Json = {
      schemas: type === 'User' ? [SCIM_USER, ...(r.data[SCIM_ENTERPRISE_USER] ? [SCIM_ENTERPRISE_USER] : [])] : [SCIM_GROUP],
      id: r.id,
      ...r.data,
      meta: { resourceType: type, created: new Date(r.created).toISOString(), lastModified: new Date(r.lastModified).toISOString(), location: location(type, r.id), version: etag(r) },
    };
    if (type === 'User') {
      out.active ??= true;
      const groups = (await store.list(tenant, 'Group')).filter((g) => ((g.data.members as Json[] | undefined) ?? []).some((m) => m.value === r.id));
      if (groups.length) out.groups = groups.map((g) => ({ value: g.id, display: g.data.displayName, $ref: location('Group', g.id) }));
    } else if (Array.isArray(r.data.members)) {
      const users = new Map((await store.list(tenant, 'User')).map((u) => [u.id, u]));
      out.members = (r.data.members as Json[]).map((m) => ({ value: m.value, $ref: location('User', String(m.value)), ...(users.has(String(m.value)) ? { display: users.get(String(m.value))!.data.displayName ?? users.get(String(m.value))!.data.userName } : {}) }));
    }
    return out;
  }

  async function readBody(request: Request): Promise<Json> {
    const len = Number(request.headers.get('content-length') ?? 0);
    if (len > maxBody) throw new ScimError(413, 'request body too large');
    const text = await request.text();
    if (Buffer.byteLength(text) > maxBody) throw new ScimError(413, 'request body too large');
    try {
      const v = JSON.parse(text) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      return v as Json;
    } catch {
      throw new ScimError(400, 'body is not a JSON object', 'invalidSyntax');
    }
  }

  async function assertUnique(tenant: string, type: 'User' | 'Group', data: Json, selfId?: string): Promise<void> {
    const key = type === 'User' ? 'userName' : 'displayName';
    const want = String(data[key]).toLowerCase();
    const clash = (await store.list(tenant, type)).find((r) => r.id !== selfId && String(r.data[key]).toLowerCase() === want);
    if (clash && type === 'User') throw new ScimError(409, `userName "${String(data[key])}" is already taken`, 'uniqueness');
    if (type === 'User' && data.externalId !== undefined) {
      const ext = (await store.list(tenant, type)).find((r) => r.id !== selfId && r.data.externalId !== undefined && r.data.externalId === data.externalId);
      if (ext) throw new ScimError(409, 'externalId is already taken', 'uniqueness');
    }
  }

  async function checkMembers(tenant: string, data: Json): Promise<void> {
    for (const m of (data.members as Json[] | undefined) ?? []) {
      if (!(await store.get(tenant, 'User', String(m.value)))) throw new ScimError(400, `member ${String(m.value)} is not a user of this tenant`, 'invalidValue');
    }
  }

  async function emit(event: ScimEvent): Promise<void> {
    await options.onChange?.(event);
  }

  const discovery = {
    ServiceProviderConfig: () => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      documentationUri: 'https://github.com/pledgeandgrow/pledgejs',
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: true },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'OAuth Bearer Token', description: 'A per-tenant bearer token', primary: true }],
      meta: { resourceType: 'ServiceProviderConfig', location: `${base}/ServiceProviderConfig` },
    }),
    ResourceTypes: () => ({
      schemas: [SCIM_LIST], totalResults: 2, startIndex: 1, itemsPerPage: 2,
      Resources: [
        { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: SCIM_USER, schemaExtensions: [{ schema: SCIM_ENTERPRISE_USER, required: false }], meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/User` } },
        { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'Group', name: 'Group', endpoint: '/Groups', schema: SCIM_GROUP, meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/Group` } },
      ],
    }),
    Schemas: () => {
      const attr = (name: string, type: string, extra: Json = {}) => ({ name, type, multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...extra });
      const resources = [
        { id: SCIM_USER, name: 'User', attributes: [attr('userName', 'string', { required: true, uniqueness: 'server' }), attr('name', 'complex'), attr('displayName', 'string'), attr('active', 'boolean'), attr('emails', 'complex', { multiValued: true }), attr('password', 'string', { mutability: 'writeOnly', returned: 'never' }), attr('groups', 'complex', { multiValued: true, mutability: 'readOnly' }), attr('externalId', 'string', { caseExact: true })] },
        { id: SCIM_GROUP, name: 'Group', attributes: [attr('displayName', 'string', { required: true }), attr('members', 'complex', { multiValued: true })] },
        { id: SCIM_ENTERPRISE_USER, name: 'EnterpriseUser', attributes: [attr('employeeNumber', 'string'), attr('department', 'string'), attr('manager', 'complex')] },
      ].map((s) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'], ...s, meta: { resourceType: 'Schema', location: `${base}/Schemas/${s.id}` } }));
      return { schemas: [SCIM_LIST], totalResults: resources.length, startIndex: 1, itemsPerPage: resources.length, Resources: resources };
    },
  };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(basePath)) return errorResponse(new ScimError(404, 'not a SCIM path'));
    const rest = url.pathname.slice(basePath.length).replace(/^\/+|\/+$/g, '');
    const [collection, id, ...extra] = rest.split('/');
    const tenant = await authenticate(request);
    const method = request.method.toUpperCase();

    if (collection === 'ServiceProviderConfig' || collection === 'ResourceTypes' || collection === 'Schemas') {
      if (method !== 'GET') throw new ScimError(405, 'method not allowed');
      const all = discovery[collection]() as Json;
      if (id && collection !== 'ServiceProviderConfig') {
        const one = (all.Resources as Json[]).find((r) => r.id === decodeURIComponent(id));
        if (!one) throw new ScimError(404, `${collection}/${id} not found`);
        return scimResponse(200, one);
      }
      return scimResponse(200, all);
    }
    const type = collection === 'Users' ? 'User' : collection === 'Groups' ? 'Group' : null;
    if (!type || extra.length) throw new ScimError(404, `unknown endpoint /${rest}`);
    if (id && !/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new ScimError(404, `${type} ${id} not found`);

    if (!id) {
      if (method === 'GET') {
        const filterParam = url.searchParams.get('filter');
        const filter = filterParam ? parseScimFilter(filterParam) : null;
        const all = await Promise.all((await store.list(tenant, type)).map((r) => render(tenant, type, r)));
        const matched = filter ? all.filter((r) => matchesScimFilter(r, filter)) : all;
        const startIndex = Math.max(1, Number.parseInt(url.searchParams.get('startIndex') ?? '1', 10) || 1);
        const countParam = url.searchParams.get('count');
        const count = Math.min(maxResults, Math.max(0, countParam === null ? maxResults : Number.parseInt(countParam, 10) || 0));
        const page = matched.slice(startIndex - 1, startIndex - 1 + count)
          .map((r) => project(r, url.searchParams.get('attributes'), url.searchParams.get('excludedAttributes')));
        return scimResponse(200, { schemas: [SCIM_LIST], totalResults: matched.length, startIndex, itemsPerPage: page.length, Resources: page });
      }
      if (method === 'POST') {
        const data = sanitize(type, await readBody(request));
        await assertUnique(tenant, type, data);
        if (type === 'Group') await checkMembers(tenant, data);
        const t = now();
        const r: ScimResource = { id: randomUUID(), data, created: t, lastModified: t, version: 1 };
        await store.put(tenant, type, r);
        const body = await render(tenant, type, r);
        await emit({ tenantId: tenant, type, action: 'created', id: r.id, resource: body });
        return scimResponse(201, body, { location: location(type, r.id), etag: etag(r) });
      }
      throw new ScimError(405, 'method not allowed');
    }

    const existing = await store.get(tenant, type, id);
    if (!existing) throw new ScimError(404, `${type} ${id} not found`);
    const ifMatch = request.headers.get('if-match');
    if (ifMatch && method !== 'GET' && ifMatch !== '*' && ifMatch !== etag(existing)) throw new ScimError(412, 'resource was changed (ETag mismatch)');

    if (method === 'GET') {
      const ifNoneMatch = request.headers.get('if-none-match');
      if (ifNoneMatch && ifNoneMatch === etag(existing)) return new Response(null, { status: 304, headers: { etag: etag(existing) } });
      const body = project(await render(tenant, type, existing), url.searchParams.get('attributes'), url.searchParams.get('excludedAttributes'));
      return scimResponse(200, body, { etag: etag(existing), location: location(type, id) });
    }
    if (method === 'DELETE') {
      await store.remove(tenant, type, id);
      if (type === 'User') {
        // A deleted user leaves every group.
        for (const g of await store.list(tenant, 'Group')) {
          const members = (g.data.members as Json[] | undefined) ?? [];
          if (members.some((m) => m.value === id)) {
            await store.put(tenant, 'Group', { ...g, data: { ...g.data, members: members.filter((m) => m.value !== id) }, lastModified: now(), version: g.version + 1 });
          }
        }
      }
      await emit({ tenantId: tenant, type, action: 'deleted', id });
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readBody(request);
      const data = method === 'PUT' ? sanitize(type, body) : applyScimPatch(type, existing.data, body);
      await assertUnique(tenant, type, data, id);
      if (type === 'Group') await checkMembers(tenant, data);
      const r: ScimResource = { ...existing, data, lastModified: now(), version: existing.version + 1 };
      await store.put(tenant, type, r);
      const out = await render(tenant, type, r);
      await emit({ tenantId: tenant, type, action: 'updated', id, resource: out });
      return scimResponse(200, out, { etag: etag(r), location: location(type, id) });
    }
    throw new ScimError(405, 'method not allowed');
  }

  return {
    store,
    /** The route handler for every method under the SCIM base path. */
    async handle(request: Request): Promise<Response> {
      try {
        return await handle(request);
      } catch (e) {
        if (e instanceof ScimError) {
          const res = errorResponse(e);
          if (e.status === 401) res.headers.set('www-authenticate', 'Bearer realm="SCIM"');
          return res;
        }
        return errorResponse(new ScimError(500, 'internal error'));
      }
    },
  };
}

export type ScimServer = ReturnType<typeof createScimServer>;
