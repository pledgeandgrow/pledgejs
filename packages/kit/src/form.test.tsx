import { unmaskCsrfToken } from 'pledgestack-shared';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { action, formResponse, issueCsrfToken } from './action';
import { Form } from './react';
import { defineSchema, f } from './schema';
import { createAuditLog } from './audit';

const Contact = defineSchema('contacts', {
  id: f.id(),
  name: f.string({ min: 2 }),
  email: f.email().pii(),
  budget: f.money('EUR'),
  topic: f.enum(['sales', 'support'] as const),
  newsletter: f.boolean(),
});

/** The opening tag of the element with `name="<name>"` (attribute order agnostic). */
function tagFor(html: string, name: string): string {
  const m = new RegExp(`<(input|select|textarea)[^>]*name="${name}"[^>]*>`).exec(html);
  if (!m) throw new Error(`no field ${name}`);
  return m[0];
}

const quietLog = createAuditLog({ sinks: [{ write() {} }] });

function post(body: FormData | string, headers: Record<string, string> = {}) {
  return new Request('http://localhost/contact', { method: 'POST', body, headers });
}

function formData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe('<Form> (ROADMAP goal 67)', () => {
  it('renders a plain POST form that works without JS: hidden CSRF + submission nonce, typed inputs', () => {
    const html = renderToString(<Form action="/contact" schema={Contact} csrfToken="tok123" submitLabel="Send" />);
    expect(html).toMatch(/^<form[^>]*>/);
    expect(html.slice(0, html.indexOf('>'))).toContain('method="post"');
    expect(html.slice(0, html.indexOf('>'))).toContain('action="/contact"');
    expect(unmaskCsrfToken(/name="_csrf" value="([^"]+)"/.exec(html)?.[1])).toBe('tok123');
    expect(tagFor(html, '_submission')).toMatch(/value="[a-f0-9]{32}"/);
    expect(tagFor(html, 'name')).toContain('required=""');
    expect(tagFor(html, 'email')).toContain('type="email"');
    expect(tagFor(html, 'email')).toContain('autoComplete="off"');
    expect(tagFor(html, 'budget')).toContain('inputMode="decimal"');
    expect(tagFor(html, 'budget')).toContain('type="text"');
    expect(tagFor(html, 'topic')).toMatch(/^<select/);
    expect(tagFor(html, 'newsletter')).toContain('type="checkbox"');
    expect(html).not.toContain('name="id"');
    expect(html).toContain('>Send</button>');
  });

  it('renders server validation errors and re-fills values (no-JS round trip)', () => {
    const html = renderToString(
      <Form action="/contact" schema={Contact} csrfToken="t" errors={{ name: 'Must be at least 2 characters', _: 'Please fix the errors' }} values={{ name: 'A', topic: 'support' }} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Must be at least 2 characters');
    expect(html).toContain('Please fix the errors');
    expect(tagFor(html, 'name')).toContain('aria-invalid="true"');
    expect(tagFor(html, 'name')).toContain('value="A"');
  });
});

describe('action().handleRequest — the server side of <Form>', () => {
  const { token } = issueCsrfToken();
  const cookie = `__pledge_csrf=${token}`;
  const valid = { _csrf: token, name: 'Ada', email: 'ada@example.com', budget: '1200.00', topic: 'sales' };

  it('rejects posts without a matching CSRF token (403)', async () => {
    const a = action({ name: 'contact.create', input: Contact, audit: { log: quietLog } }, async (i) => i);
    expect(await a.handleRequest(post(formData(valid)))).toMatchObject({ ok: false, status: 403 });
    expect(await a.handleRequest(post(formData({ ...valid, _csrf: 'x'.repeat(64) }), { cookie }))).toMatchObject({ ok: false, status: 403 });
    expect(await a.handleRequest(new Request('http://localhost/contact', { method: 'GET' }))).toMatchObject({ status: 405 });
  });

  it('returns 422 with per-field errors and echoes non-PII values for re-render', async () => {
    const a = action({ name: 'contact.create', input: Contact, audit: { log: quietLog } }, async (i) => i);
    const r = await a.handleRequest(post(formData({ ...valid, name: 'A', email: 'bad', budget: '12.345' }), { cookie }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(422);
      expect(Object.keys(r.errors ?? {}).sort()).toEqual(['budget', 'email', 'name']);
      expect(r.values).toMatchObject({ name: 'A', topic: 'sales' });
      expect(r.values).not.toHaveProperty('email');
      expect(r.values).not.toHaveProperty('_csrf');
    }
  });

  it('succeeds with typed input, and a double submit of the same nonce runs the handler once', async () => {
    let calls = 0;
    const a = action({ name: 'contact.create', input: Contact, revalidate: ['contacts'], audit: { log: quietLog } }, async (i) => {
      calls++;
      expect(i.budget.toDecimal()).toBe('1200.00');
      expect(i.newsletter).toBe(false);
      return { id: `c${calls}` };
    });
    const nonce = 'a'.repeat(32);
    const [r1, r2] = await Promise.all([
      a.handleRequest(post(formData({ ...valid, _submission: nonce }), { cookie })),
      a.handleRequest(post(formData({ ...valid, _submission: nonce }), { cookie })),
    ]);
    expect(r1).toEqual({ ok: true, data: { id: 'c1' }, revalidate: ['contacts'] });
    expect(r2).toEqual(r1);
    expect(calls).toBe(1);
    await a.handleRequest(post(formData({ ...valid, _submission: 'b'.repeat(32) }), { cookie }));
    expect(calls).toBe(2);
  });

  it('accepts enhanced fetch posts (header token) and answers JSON; no-JS success redirects 303', async () => {
    const a = action({ name: 'contact.create', input: Contact, audit: { log: quietLog } }, async () => ({ id: 'c1' }));
    const req = post(formData({ ...valid, _csrf: '' }), { cookie, 'x-pledge-csrf': token, 'x-pledge-form': '1' });
    const result = await a.handleRequest(req);
    expect(result.ok).toBe(true);
    const json = formResponse(result, req)!;
    expect(json.headers.get('content-type')).toContain('application/json');
    expect(await json.json()).toMatchObject({ ok: true, data: { id: 'c1' } });

    const plain = post(formData(valid), { cookie });
    const r = formResponse(await a.handleRequest(plain), plain, { redirectTo: '/contacts' })!;
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/contacts');
    expect(() => formResponse({ ok: true, data: 1, revalidate: [] }, plain, { redirectTo: '//evil.example' })).toThrow(/same-origin/);
    expect(formResponse({ ok: false, status: 422, error: 'x' }, plain)).toBeNull();
  });
});
