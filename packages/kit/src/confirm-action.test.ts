import { describe, expect, it } from 'vitest';
import { DEFAULT_CSP, generateCspHeader, generateSecurityHeaders } from 'pledgestack-auth';
import { action } from './action';
import { CONFIRM_FIELD, CSRF_HOST_COOKIE, CSRF_FIELD } from './constants';

/** ROADMAP-2 goal 157 — clickjacking / UI-redress tests for destructive confirmations. */
const CSRF = 'a'.repeat(43);
const deleteWorkspace = action({ name: 'workspace.delete', confirm: 'delete acme', audit: false }, () => ({ deleted: true }));

function post(fields: Record<string, string>, headers: Record<string, string> = {}): Request {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request('https://app.test/actions/delete', { method: 'POST', body, headers: { cookie: `${CSRF_HOST_COOKIE}=${CSRF}`, ...headers } });
}

describe('action({ confirm }) on the server', () => {
  it('refuses a submission without the typed phrase (428), accepts it with the phrase', async () => {
    expect(await deleteWorkspace.handleRequest(post({ [CSRF_FIELD]: CSRF }))).toMatchObject({ ok: false, status: 428 });
    expect(await deleteWorkspace.handleRequest(post({ [CSRF_FIELD]: CSRF, [CONFIRM_FIELD]: 'delete ACME' }))).toMatchObject({ ok: false, status: 428 });
    expect(await deleteWorkspace.handleRequest(post({ [CSRF_FIELD]: CSRF, [CONFIRM_FIELD]: 'delete acme' }))).toMatchObject({ ok: true, data: { deleted: true } });
  });

  it('refuses a confirmed submission made from inside a frame (Sec-Fetch-Dest)', async () => {
    for (const dest of ['iframe', 'frame', 'embed', 'object']) {
      const r = await deleteWorkspace.handleRequest(post({ [CSRF_FIELD]: CSRF, [CONFIRM_FIELD]: 'delete acme' }, { 'sec-fetch-dest': dest }));
      expect(r).toMatchObject({ ok: false, status: 403 });
    }
    expect(await deleteWorkspace.handleRequest(post({ [CSRF_FIELD]: CSRF, [CONFIRM_FIELD]: 'delete acme' }, { 'sec-fetch-dest': 'document' }))).toMatchObject({ ok: true });
  });

  it("default headers forbid framing: frame-ancestors 'none' and X-Frame-Options DENY", () => {
    expect(generateCspHeader(DEFAULT_CSP)).toMatch(/frame-ancestors 'none'/);
    expect(generateSecurityHeaders()['X-Frame-Options']).toBe('DENY');
  });
});

