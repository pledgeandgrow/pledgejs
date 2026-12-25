import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { CSRF_COOKIE, CSRF_FIELD, verifyCsrf } from 'pledgestack/kit';
import { generateTOTPCode } from 'pledgestack/auth';
import { listAudit } from '../app/lib/audit';
import { login } from '../app/lib/auth-flow';
import { LoginInput } from '../app/lib/schema';
import type { Ops } from '../app/lib/ops';
import { demoTotpSecret } from '../app/lib/seed';
import { stepUp, actionCtx } from '../app/lib/actions';

const PASSWORD = `Unit-Test-${randomBytes(6).toString('hex')}`;
const TOTP_SEED = randomBytes(16).toString('hex');
const CSRF = 'c'.repeat(64);
let ops: Ops;

beforeAll(async () => {
  Object.assign(process.env, {
    PLEDGE_SESSION_SECRET: randomBytes(32).toString('hex'),
    OPS_FIELD_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    OPS_DB_PATH: ':memory:',
    OPS_SEED: 'demo',
    OPS_DEMO_PASSWORD: PASSWORD,
    OPS_DEMO_TOTP_SEED: TOTP_SEED,
  });
  ops = await (await import('../app/lib/ops')).getOps();
});

function attempt(email: string, password: string, opts: { csrf?: string | null } = {}) {
  const form = new FormData();
  form.set('email', email);
  form.set('password', password);
  if (opts.csrf !== null) form.set(CSRF_FIELD, opts.csrf ?? CSRF);
  const request = new Request('http://localhost/api/auth/login', { method: 'POST', headers: { cookie: `${CSRF_COOKIE}=${CSRF}` } });
  return login(ops, { csrf: verifyCsrf(request, form.get(CSRF_FIELD)), input: LoginInput.parseForm(form) }, null);
}

describe('sign-in', () => {
  it('refuses a missing or wrong CSRF token before looking at credentials', async () => {
    expect(await attempt('ada@ops.example', PASSWORD, { csrf: null })).toMatchObject({ ok: false, status: 403 });
    expect(await attempt('ada@ops.example', PASSWORD, { csrf: 'd'.repeat(64) })).toMatchObject({ ok: false, status: 403 });
  });

  it('gives the same answer for a wrong password and an unknown account', async () => {
    const wrong = await attempt('grace@ops.example', 'wrong-password-1');
    const unknown = await attempt('nobody@ops.example', 'wrong-password-1');
    expect(wrong).toEqual(unknown);
    expect(wrong).toMatchObject({ ok: false, status: 401 });
  });

  it('issues a fresh session cookie and audits the sign-in', async () => {
    const r = await attempt('Ada@Ops.Example', PASSWORD);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.setCookie).toMatch(/HttpOnly/i);
    expect(r.setCookie).toMatch(/SameSite=Strict/i);
    const [last] = await listAudit(ops.db, { action: 'auth.login', outcome: 'success' });
    expect(last).toMatchObject({ actor: 'stf_ada', target: 'staff/stf_ada' });
    // The password is never in the audit log.
    const all = JSON.stringify(await listAudit(ops.db, { limit: 500 }));
    expect(all).not.toContain(PASSWORD);
  });

  it('locks the account after five failures, even for the right password', async () => {
    for (let i = 0; i < 5; i++) await attempt('vic@ops.example', `wrong-${i}-password`);
    expect(await attempt('vic@ops.example', PASSWORD)).toMatchObject({ ok: false, status: 429 });
    const [locked] = await listAudit(ops.db, { action: 'auth.login', outcome: 'denied' });
    expect(locked.meta).toEqual({ reason: 'locked' });
  });
});

describe('step-up', () => {
  it('accepts a current TOTP code once and marks the session', async () => {
    const session = { userId: 'stf_sam', role: 'support', amr: ['pwd'], authAt: Date.now() - 3600_000 } as never;
    const ctx = actionCtx({ ops, user: { id: 'stf_sam', name: 'Sam Support', email: 'sam@ops.example', role: 'support' }, session, sessionId: 's1' } as never);
    const code = generateTOTPCode(demoTotpSecret(TOTP_SEED, 'sam@ops.example'));
    const run = async (c: string) => {
      const form = new FormData();
      form.set(CSRF_FIELD, CSRF);
      form.set('code', c);
      const request = new Request('http://localhost/api/auth/step-up', { method: 'POST', body: form, headers: { cookie: `${CSRF_COOKIE}=${CSRF}` } });
      return stepUp.handleRequest(request, ctx);
    };
    const ok = await run(code);
    expect(ok.ok).toBe(true);
    expect(ok.ok && (ok.data as { session: { amr: string[] } }).session.amr).toContain('totp');
    // Replay of the same code is refused.
    expect((await run(code)).ok).toBe(false);
    expect((await run('000000')).ok).toBe(false);
  });
});
