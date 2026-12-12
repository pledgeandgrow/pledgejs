/**
 * SCIM 2.0 conformance suite (ROADMAP-2 goal 179). Written against RFC 7643 /
 * RFC 7644 and the request shapes the common provisioning clients send
 * (Microsoft Entra ID's SCIM validator flows, Okta's SCIM 2.0 test plan):
 * every test is one client step, run in order against one server, so the
 * suite reads like a provisioning session.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SCIM_ENTERPRISE_USER, SCIM_ERROR, SCIM_GROUP, SCIM_LIST, SCIM_PATCH, SCIM_USER,
  createScimServer, createScimToken, matchesScimFilter, parseScimFilter, type ScimEvent,
} from './scim';

const BASE = 'https://app.example.com/scim/v2';
const acme = createScimToken();
const globex = createScimToken();
const events: ScimEvent[] = [];
let clock = Date.UTC(2026, 11, 12, 9, 0, 0);
const server = createScimServer({
  baseUrl: BASE,
  tokens: { acme: [acme.hash], globex: [globex.hash] },
  onChange: (e) => { events.push(e); },
  now: () => (clock += 1000),
});

type Json = Record<string, any>;

async function call(method: string, path: string, body?: unknown, opts: { token?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: Json; headers: Headers }> {
  const res = await server.handle(new Request(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${opts.token ?? acme.token}`, 'content-type': 'application/scim+json', ...opts.headers },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  }));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {}, headers: res.headers };
}

const patch = (...Operations: Json[]) => ({ schemas: [SCIM_PATCH], Operations });

const ada = {
  schemas: [SCIM_USER, SCIM_ENTERPRISE_USER],
  userName: 'ada@acme.example',
  externalId: 'entra-0001',
  name: { givenName: 'Ada', familyName: 'Lovelace', formatted: 'Ada Lovelace' },
  displayName: 'Ada Lovelace',
  active: true,
  password: 'never-stored-Secret1!',
  emails: [{ value: 'ada@acme.example', type: 'work', primary: true }],
  [SCIM_ENTERPRISE_USER]: { department: 'Engineering', employeeNumber: '42' },
};

const ids: Record<string, string> = {};

describe('SCIM 2.0 conformance: discovery', () => {
  it('ServiceProviderConfig advertises patch, filter and etag; no bulk, sort or password change', async () => {
    const { status, body, headers } = await call('GET', '/ServiceProviderConfig');
    expect(status).toBe(200);
    expect(headers.get('content-type')).toContain('application/scim+json');
    expect(body).toMatchObject({ patch: { supported: true }, filter: { supported: true, maxResults: 200 }, etag: { supported: true }, bulk: { supported: false }, sort: { supported: false }, changePassword: { supported: false } });
    expect(body.authenticationSchemes[0].type).toBe('oauthbearertoken');
  });

  it('ResourceTypes and Schemas list User (with the enterprise extension) and Group', async () => {
    const types = await call('GET', '/ResourceTypes');
    expect(types.body.Resources.map((r: Json) => [r.id, r.endpoint, r.schema])).toEqual([['User', '/Users', SCIM_USER], ['Group', '/Groups', SCIM_GROUP]]);
    expect((await call('GET', '/ResourceTypes/User')).body.schemaExtensions[0].schema).toBe(SCIM_ENTERPRISE_USER);
    const schemas = await call('GET', '/Schemas');
    expect(schemas.body.Resources.map((s: Json) => s.id)).toEqual([SCIM_USER, SCIM_GROUP, SCIM_ENTERPRISE_USER]);
    const password = schemas.body.Resources[0].attributes.find((a: Json) => a.name === 'password');
    expect(password).toMatchObject({ mutability: 'writeOnly', returned: 'never' });
    expect((await call('GET', '/Schemas/nope')).status).toBe(404);
  });
});

describe('SCIM 2.0 conformance: authentication and tenancy', () => {
  it('refuses missing, malformed and unknown tokens with 401 and WWW-Authenticate', async () => {
    const none = await server.handle(new Request(`${BASE}/Users`));
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
    expect((await call('GET', '/Users', undefined, { token: 'scim_not-a-real-token-at-all' })).status).toBe(401);
    const body = (await call('GET', '/Users', undefined, { token: 'x' })).body;
    expect(body).toMatchObject({ schemas: [SCIM_ERROR], status: '401' });
  });

  it('tokens are stored only as hashes', () => {
    expect(acme.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(acme.token).not.toContain(acme.hash);
  });
});

describe('SCIM 2.0 conformance: users', () => {
  beforeAll(() => { events.length = 0; });

  it('POST /Users creates a user: 201, Location, ETag, meta, no password in the response', async () => {
    const { status, body, headers } = await call('POST', '/Users', ada);
    expect(status).toBe(201);
    ids.ada = body.id;
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers.get('location')).toBe(`${BASE}/Users/${body.id}`);
    expect(headers.get('etag')).toBe('W/"1"');
    expect(body.schemas).toEqual([SCIM_USER, SCIM_ENTERPRISE_USER]);
    expect(body).toMatchObject({ userName: 'ada@acme.example', active: true, name: { givenName: 'Ada' }, [SCIM_ENTERPRISE_USER]: { department: 'Engineering' } });
    expect(body.meta).toMatchObject({ resourceType: 'User', location: `${BASE}/Users/${body.id}`, version: 'W/"1"' });
    expect(Date.parse(body.meta.created)).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain('never-stored');
    expect(events.at(-1)).toMatchObject({ tenantId: 'acme', type: 'User', action: 'created', id: body.id });
  });

  it('POST with an existing userName (case-insensitive) or externalId → 409 uniqueness', async () => {
    const dupe = await call('POST', '/Users', { ...ada, userName: 'ADA@acme.example', externalId: 'other' });
    expect(dupe.status).toBe(409);
    expect(dupe.body).toMatchObject({ schemas: [SCIM_ERROR], status: '409', scimType: 'uniqueness' });
    expect((await call('POST', '/Users', { ...ada, userName: 'other@acme.example' })).body.scimType).toBe('uniqueness');
  });

  it('POST rejects a missing userName, unknown attributes and malformed JSON with 400', async () => {
    expect((await call('POST', '/Users', { schemas: [SCIM_USER], displayName: 'x' })).body).toMatchObject({ status: '400', scimType: 'invalidValue' });
    expect((await call('POST', '/Users', { schemas: [SCIM_USER], userName: 'x@acme.example', favouriteColour: 'red' })).body).toMatchObject({ status: '400', scimType: 'invalidSyntax' });
    expect((await call('POST', '/Users', '{not json')).body).toMatchObject({ status: '400', scimType: 'invalidSyntax' });
    expect((await call('POST', '/Users', { schemas: [SCIM_USER], userName: 'y@acme.example', active: 'maybe' })).status).toBe(400);
  });

  it('GET /Users/:id returns the user; If-None-Match with the current ETag → 304', async () => {
    const { status, body, headers } = await call('GET', `/Users/${ids.ada}`);
    expect(status).toBe(200);
    expect(body.userName).toBe('ada@acme.example');
    expect((await call('GET', `/Users/${ids.ada}`, undefined, { headers: { 'if-none-match': headers.get('etag')! } })).status).toBe(304);
    expect((await call('GET', '/Users/00000000-0000-0000-0000-000000000000')).body).toMatchObject({ schemas: [SCIM_ERROR], status: '404' });
  });

  it('another tenant cannot see, change or delete the user', async () => {
    const opts = { token: globex.token };
    expect((await call('GET', `/Users/${ids.ada}`, undefined, opts)).status).toBe(404);
    expect((await call('GET', '/Users?filter=userName eq "ada@acme.example"', undefined, opts)).body.totalResults).toBe(0);
    expect((await call('PATCH', `/Users/${ids.ada}`, patch({ op: 'replace', path: 'active', value: false }), opts)).status).toBe(404);
    expect((await call('DELETE', `/Users/${ids.ada}`, undefined, opts)).status).toBe(404);
    // …and may reuse the same userName in its own tenant.
    expect((await call('POST', '/Users', ada, opts)).status).toBe(201);
  });

  it('GET /Users?filter=userName eq … finds the user (Entra\'s existence check); no match → empty list', async () => {
    const found = await call('GET', `/Users?filter=${encodeURIComponent('userName eq "Ada@Acme.example"')}`);
    expect(found.body).toMatchObject({ schemas: [SCIM_LIST], totalResults: 1, startIndex: 1, itemsPerPage: 1 });
    expect(found.body.Resources[0].id).toBe(ids.ada);
    const none = await call('GET', `/Users?filter=${encodeURIComponent('userName eq "nobody@acme.example"')}`);
    expect(none.body).toMatchObject({ totalResults: 0, Resources: [] });
    expect((await call('GET', `/Users?filter=${encodeURIComponent('externalId eq "entra-0001"')}`)).body.totalResults).toBe(1);
    expect((await call('GET', `/Users?filter=${encodeURIComponent('externalId eq "ENTRA-0001"')}`)).body.totalResults).toBe(0); // caseExact
  });

  it('list pagination: startIndex, count, totalResults, itemsPerPage', async () => {
    for (let n = 1; n <= 4; n++) {
      const r = await call('POST', '/Users', { schemas: [SCIM_USER], userName: `user${n}@acme.example`, name: { givenName: `U${n}` }, emails: [{ value: `user${n}@acme.example`, type: n % 2 ? 'work' : 'home' }] });
      ids[`u${n}`] = r.body.id;
    }
    const page = await call('GET', '/Users?startIndex=2&count=2');
    expect(page.body).toMatchObject({ totalResults: 5, startIndex: 2, itemsPerPage: 2 });
    expect(page.body.Resources.map((u: Json) => u.userName)).toEqual(['user1@acme.example', 'user2@acme.example']);
    expect((await call('GET', '/Users?count=0')).body).toMatchObject({ totalResults: 5, itemsPerPage: 0, Resources: [] });
    expect((await call('GET', '/Users?startIndex=99')).body.Resources).toEqual([]);
  });

  it('filters: co, sw, ew, pr, ne, and/or/not, parentheses and value paths', async () => {
    const q = async (f: string) => (await call('GET', `/Users?filter=${encodeURIComponent(f)}`)).body.Resources.map((u: Json) => u.userName).sort();
    expect(await q('userName sw "user"')).toHaveLength(4);
    expect(await q('userName co "ER3"')).toEqual(['user3@acme.example']);
    expect(await q('userName ew "acme.example" and name.givenName eq "u2"')).toEqual(['user2@acme.example']);
    expect(await q('emails[type eq "home"]')).toEqual(['user2@acme.example', 'user4@acme.example']);
    expect(await q('emails[type eq "work" and value co "1"] or userName eq "user4@acme.example"')).toEqual(['user1@acme.example', 'user4@acme.example']);
    expect(await q('not (userName sw "user")')).toEqual(['ada@acme.example']);
    expect(await q(`${SCIM_ENTERPRISE_USER}:department eq "Engineering"`)).toEqual(['ada@acme.example']);
    expect(await q('urn:ietf:params:scim:schemas:core:2.0:User:userName eq "user1@acme.example"')).toEqual(['user1@acme.example']);
    expect(await q('externalId pr')).toEqual(['ada@acme.example']);
    expect(await q('emails.value ew "4@acme.example"')).toEqual(['user4@acme.example']);
    expect(await q('meta.created gt "2000-01-01T00:00:00Z" and userName ne "ada@acme.example"')).toHaveLength(4);
  });

  it('an invalid filter → 400 invalidFilter', async () => {
    for (const bad of ['userName eq', 'userName xx "a"', '(userName eq "a"', 'userName eq "a" junk', 'emails[type eq "work"', '"a" eq userName']) {
      const r = await call('GET', `/Users?filter=${encodeURIComponent(bad)}`);
      expect(r.status, bad).toBe(400);
      expect(r.body.scimType, bad).toBe('invalidFilter');
    }
  });

  it('attributes / excludedAttributes trim the response (id and schemas stay)', async () => {
    const only = await call('GET', `/Users/${ids.ada}?attributes=userName,name.givenName`);
    expect(Object.keys(only.body).sort()).toEqual(['id', 'name', 'schemas', 'userName']);
    const without = await call('GET', `/Users?filter=${encodeURIComponent('userName eq "ada@acme.example"')}&excludedAttributes=emails,meta`);
    expect(without.body.Resources[0]).not.toHaveProperty('emails');
    expect(without.body.Resources[0]).not.toHaveProperty('meta');
    expect(without.body.Resources[0]).toHaveProperty('id');
  });

  it('PATCH replace (Entra style): path-less value, dotted path, value-path filter and enterprise attribute', async () => {
    const r = await call('PATCH', `/Users/${ids.ada}`, patch(
      { op: 'Replace', path: 'displayName', value: 'Ada King' },
      { op: 'Replace', path: 'name.familyName', value: 'King' },
      { op: 'replace', path: 'emails[type eq "work"].value', value: 'ada.king@acme.example' },
      { op: 'Add', path: 'phoneNumbers[type eq "mobile"].value', value: '+44 20 7946 0000' },
      { op: 'Replace', path: `${SCIM_ENTERPRISE_USER}:department`, value: 'Research' },
      { op: 'replace', value: { title: 'Countess', 'name.givenName': 'Augusta Ada', id: 'ignored' } },
    ));
    expect(r.status).toBe(200);
    expect(r.headers.get('etag')).toBe('W/"2"');
    expect(r.body).toMatchObject({
      id: ids.ada, displayName: 'Ada King', title: 'Countess', name: { givenName: 'Augusta Ada', familyName: 'King' },
      emails: [{ value: 'ada.king@acme.example', type: 'work', primary: true }],
      phoneNumbers: [{ type: 'mobile', value: '+44 20 7946 0000' }],
      [SCIM_ENTERPRISE_USER]: { department: 'Research', employeeNumber: '42' },
    });
    expect(events.at(-1)).toMatchObject({ action: 'updated', id: ids.ada });
  });

  it('PATCH deactivates (active=false, also as the string "False") and the app hook sees it', async () => {
    const r = await call('PATCH', `/Users/${ids.u1}`, patch({ op: 'Replace', path: 'active', value: 'False' }));
    expect(r.body.active).toBe(false);
    expect(events.at(-1)?.resource).toMatchObject({ active: false, userName: 'user1@acme.example' });
    expect((await call('PATCH', `/Users/${ids.u1}`, patch({ op: 'replace', value: { active: true } }))).body.active).toBe(true);
  });

  it('PATCH remove: attribute, sub-attribute and filtered value; required attributes cannot be removed', async () => {
    const r = await call('PATCH', `/Users/${ids.ada}`, patch(
      { op: 'remove', path: 'title' },
      { op: 'remove', path: 'phoneNumbers[type eq "mobile"]' },
      { op: 'remove', path: 'name.formatted' },
    ));
    expect(r.body).not.toHaveProperty('title');
    expect(r.body.phoneNumbers).toEqual([]);
    expect(r.body.name).not.toHaveProperty('formatted');
    expect((await call('PATCH', `/Users/${ids.ada}`, patch({ op: 'remove', path: 'userName' }))).body).toMatchObject({ status: '400', scimType: 'mutability' });
    expect((await call('PATCH', `/Users/${ids.ada}`, patch({ op: 'replace', path: 'id', value: 'x' }))).body.scimType).toBe('mutability');
    expect((await call('PATCH', `/Users/${ids.ada}`, patch({ op: 'remove' }))).body.scimType).toBe('noTarget');
    expect((await call('PATCH', `/Users/${ids.ada}`, patch({ op: 'move', path: 'title' }))).status).toBe(400);
    expect((await call('PATCH', `/Users/${ids.ada}`, { Operations: [] })).body.scimType).toBe('invalidSyntax');
  });

  it('PATCH to a taken userName → 409; If-Match with a stale ETag → 412', async () => {
    expect((await call('PATCH', `/Users/${ids.u2}`, patch({ op: 'replace', path: 'userName', value: 'user3@acme.example' }))).status).toBe(409);
    expect((await call('PATCH', `/Users/${ids.u2}`, patch({ op: 'replace', path: 'title', value: 'x' }), { headers: { 'if-match': 'W/"999"' } })).status).toBe(412);
  });

  it('PUT replaces the whole user (attributes not sent are cleared)', async () => {
    const r = await call('PUT', `/Users/${ids.u2}`, { schemas: [SCIM_USER], userName: 'user2@acme.example', displayName: 'User Two', active: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ displayName: 'User Two' });
    expect(r.body).not.toHaveProperty('emails');
    expect(r.body).not.toHaveProperty('name');
  });
});

describe('SCIM 2.0 conformance: groups', () => {
  it('POST /Groups with members; members must be users of the tenant', async () => {
    const r = await call('POST', '/Groups', { schemas: [SCIM_GROUP], displayName: 'Engineering', externalId: 'g-eng', members: [{ value: ids.ada, display: 'ignored' }] });
    expect(r.status).toBe(201);
    ids.eng = r.body.id;
    expect(r.headers.get('location')).toBe(`${BASE}/Groups/${r.body.id}`);
    expect(r.body).toMatchObject({ schemas: [SCIM_GROUP], displayName: 'Engineering', meta: { resourceType: 'Group' } });
    expect(r.body.members).toEqual([{ value: ids.ada, $ref: `${BASE}/Users/${ids.ada}`, display: 'Ada King' }]);
    const foreign = await call('POST', '/Groups', { schemas: [SCIM_GROUP], displayName: 'X', members: [{ value: '00000000-0000-0000-0000-000000000000' }] });
    expect(foreign.body).toMatchObject({ status: '400', scimType: 'invalidValue' });
    expect((await call('POST', '/Groups', { schemas: [SCIM_GROUP] })).status).toBe(400);
  });

  it('the user resource lists its groups (read-only)', async () => {
    const r = await call('GET', `/Users/${ids.ada}`);
    expect(r.body.groups).toEqual([{ value: ids.eng, display: 'Engineering', $ref: `${BASE}/Groups/${ids.eng}` }]);
    expect((await call('GET', `/Users?filter=${encodeURIComponent(`groups.value eq "${ids.eng}"`)}`)).body.totalResults).toBe(1);
  });

  it('GET /Groups?filter=displayName eq … and excludedAttributes=members (Entra)', async () => {
    const r = await call('GET', `/Groups?filter=${encodeURIComponent('displayName eq "engineering"')}&excludedAttributes=members`);
    expect(r.body.totalResults).toBe(1);
    expect(r.body.Resources[0]).not.toHaveProperty('members');
    expect(r.body.Resources[0].id).toBe(ids.eng);
  });

  it('PATCH add members (no duplicates), remove one with a value filter, remove several Okta-style', async () => {
    let r = await call('PATCH', `/Groups/${ids.eng}`, patch({ op: 'Add', path: 'members', value: [{ value: ids.u1 }, { value: ids.u2 }, { value: ids.ada }] }));
    expect(r.body.members.map((m: Json) => m.value)).toEqual([ids.ada, ids.u1, ids.u2]);
    r = await call('PATCH', `/Groups/${ids.eng}`, patch({ op: 'Remove', path: `members[value eq "${ids.u1}"]` }));
    expect(r.body.members.map((m: Json) => m.value)).toEqual([ids.ada, ids.u2]);
    r = await call('PATCH', `/Groups/${ids.eng}`, patch({ op: 'remove', path: 'members', value: [{ value: ids.u2 }] }));
    expect(r.body.members.map((m: Json) => m.value)).toEqual([ids.ada]);
    expect((await call('PATCH', `/Groups/${ids.eng}`, patch({ op: 'add', path: 'members', value: [{ value: 'not-a-user' }] }))).status).toBe(400);
  });

  it('PATCH replace displayName and replace all members; PUT replaces the group', async () => {
    let r = await call('PATCH', `/Groups/${ids.eng}`, patch({ op: 'replace', value: { displayName: 'R&D' } }, { op: 'replace', path: 'members', value: [{ value: ids.u3 }, { value: ids.u4 }] }));
    expect(r.body.displayName).toBe('R&D');
    expect(r.body.members.map((m: Json) => m.value)).toEqual([ids.u3, ids.u4]);
    r = await call('PUT', `/Groups/${ids.eng}`, { schemas: [SCIM_GROUP], displayName: 'Engineering', members: [{ value: ids.ada }, { value: ids.u4 }] });
    expect(r.body).toMatchObject({ displayName: 'Engineering' });
    expect(r.body.members.map((m: Json) => m.value)).toEqual([ids.ada, ids.u4]);
  });

  it('DELETE a user removes it from its groups; DELETE /Groups/:id → 204, then 404', async () => {
    expect((await call('DELETE', `/Users/${ids.u4}`)).status).toBe(204);
    expect((await call('GET', `/Users/${ids.u4}`)).status).toBe(404);
    expect((await call('GET', `/Groups/${ids.eng}`)).body.members.map((m: Json) => m.value)).toEqual([ids.ada]);
    expect(events.find((e) => e.action === 'deleted' && e.id === ids.u4)).toBeTruthy();
    expect((await call('DELETE', `/Groups/${ids.eng}`)).status).toBe(204);
    expect((await call('GET', `/Groups/${ids.eng}`)).status).toBe(404);
  });
});

describe('SCIM 2.0 conformance: protocol errors', () => {
  it('unknown endpoints, methods and oversized bodies', async () => {
    expect((await call('GET', '/Widgets')).status).toBe(404);
    expect((await call('DELETE', '/Users')).status).toBe(405);
    expect((await call('POST', '/ServiceProviderConfig', {})).status).toBe(405);
    expect((await call('GET', '/Users/a/b')).status).toBe(404);
    expect((await call('GET', '/Users/<script>')).status).toBe(404);
    const big = await call('POST', '/Users', { schemas: [SCIM_USER], userName: 'big@acme.example', title: 'x'.repeat(1024 * 1024) });
    expect(big.status).toBe(413);
    const outside = await server.handle(new Request('https://app.example.com/other', { headers: { authorization: `Bearer ${acme.token}` } }));
    expect(outside.status).toBe(404);
  });

  it('the filter parser and matcher work on their own', () => {
    expect(parseScimFilter('a eq "x" or b eq "y" and c pr')).toEqual({ op: 'or', left: { op: 'eq', path: 'a', value: 'x' }, right: { op: 'and', left: { op: 'eq', path: 'b', value: 'y' }, right: { op: 'pr', path: 'c' } } });
    expect(parseScimFilter('n ge 2 and flag eq true and x eq null')).toBeTruthy();
    expect(matchesScimFilter({ n: 3, flag: true }, parseScimFilter('n ge 2 and flag eq true'))).toBe(true);
    expect(matchesScimFilter({ n: 1 }, parseScimFilter('n gt 2 or n lt 0'))).toBe(false);
    expect(matchesScimFilter({ s: 'Ab' }, parseScimFilter('s le "b" and s lt "b" and s ge "a" and s gt "a"'))).toBe(true);
    expect(parseScimFilter('s eq "say \\"hi\\""')).toEqual({ op: 'eq', path: 's', value: 'say "hi"' });
    expect(() => parseScimFilter('x eq "'.padEnd(3000, 'a'))).toThrow(/too long/);
    expect(() => parseScimFilter(`${'('.repeat(40)}a pr${')'.repeat(40)}`)).toThrow(/nested too deeply/);
  });
});
