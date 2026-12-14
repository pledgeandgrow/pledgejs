import { describe, expect, it } from 'vitest';
import { action, issueActionToken, issueCsrfToken, verifyActionToken } from './action';
import { createAuditLog, MemoryAuditSink } from './audit';

/** ROADMAP-2 goal 156 — server-action replay protection. */
describe('action replay protection', () => {
  const { token: csrf, setCookie } = issueCsrfToken();
  const cookie = setCookie.split(';')[0];
  const post = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    fd.set('_csrf', csrf);
    return new Request('http://localhost/refund', { method: 'POST', body: fd, headers: { cookie } });
  };
  const opts = { secret: 'test-secret-0123456789abcdef' };

  it('accepts a token once and refuses the replayed post with 409', async () => {
    const sink = new MemoryAuditSink();
    let calls = 0;
    const refund = action({ name: 'orders.refund', replay: opts, audit: { log: createAuditLog({ sinks: [sink] }) } }, () => ++calls);
    const token = refund.issueToken();
    const first = await refund.handleRequest(post({ _submission: token }));
    expect(first.ok).toBe(true);
    expect(first.nextToken).toMatch(/^[\w-]+\.\d+\.[\w-]+$/);
    const replayed = await refund.handleRequest(post({ _submission: token }));
    expect(replayed).toMatchObject({ ok: false, status: 409 });
    expect(calls).toBe(1);
    expect(sink.events.map((e) => e.outcome)).toEqual(['success', 'denied']);
    // The next token works once.
    expect((await refund.handleRequest(post({ _submission: first.nextToken! }))).ok).toBe(true);
    expect(calls).toBe(2);
  });

  it('refuses posts without a token, with a forged token, or a token for another action', async () => {
    const refund = action({ name: 'orders.refund', replay: opts, audit: false }, () => 1);
    expect((await refund.handleRequest(post({}))).status).toBe(409);
    expect((await refund.handleRequest(post({ _submission: 'a'.repeat(32) }))).status).toBe(409);
    const other = issueActionToken('users.delete', opts);
    expect((await refund.handleRequest(post({ _submission: other }))).status).toBe(409);
    const [id, exp] = refund.issueToken().split('.');
    expect((await refund.handleRequest(post({ _submission: `${id}.${exp}.AAAA` }))).status).toBe(409);
  });

  it('expires tokens', async () => {
    let now = 1_000_000;
    const o = { ...opts, ttlMs: 60_000, now: () => now };
    const refund = action({ name: 'orders.refund', replay: o, audit: false }, () => 1);
    const token = refund.issueToken();
    expect(verifyActionToken('orders.refund', token, o)).not.toBeNull();
    now += 60_001;
    expect(verifyActionToken('orders.refund', token, o)).toBeNull();
    expect((await refund.handleRequest(post({ _submission: token }))).status).toBe(409);
  });

  it('a concurrent double post runs the handler once', async () => {
    let calls = 0;
    const refund = action({ name: 'orders.refund', replay: opts, audit: false }, async () => ++calls);
    const token = refund.issueToken();
    const results = await Promise.all([refund.handleRequest(post({ _submission: token })), refund.handleRequest(post({ _submission: token }))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(calls).toBe(1);
  });
});

/** ROADMAP-2 goal 141 — `action({ stepUp })`. */
describe('action step-up', () => {
  it('refuses a stale session with 401 stepUp and runs after re-authentication', async () => {
    let calls = 0;
    const exportAll = action({ name: 'users.export', stepUp: { maxAgeSec: 300 }, audit: false }, () => ++calls);
    const stale = await exportAll.run({}, { session: { userId: 'u1', authAt: Date.now() - 3_600_000, amr: ['webauthn'] } });
    expect(stale).toMatchObject({ ok: false, status: 401, stepUp: true });
    expect((await exportAll.run({}, { session: null })).ok).toBe(false);
    expect(calls).toBe(0);
    const fresh = await exportAll.run({}, { session: { userId: 'u1', authAt: Date.now() - 5_000, amr: ['pwd', 'webauthn'] } });
    expect(fresh.ok).toBe(true);
    expect(calls).toBe(1);
  });
});
