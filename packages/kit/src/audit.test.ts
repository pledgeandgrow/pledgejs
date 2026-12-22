import { describe, expect, it } from 'vitest';
import { action } from './action';
import { verifyAuditChain } from 'pledgestack-shared';
import { actionAuditHook, auditDiff, createAuditLog, MemoryAuditSink, REDACTED, type AuditEvent } from './audit';
import { Money } from './money';
import { defineSchema, f } from './schema';
import { tenantScope } from './tenancy';

const Customer = defineSchema('customers', {
  id: f.id(),
  name: f.string(),
  email: f.email().pii(),
  plan: f.enum(['free', 'pro'] as const),
  balance: f.money('EUR').optional(),
});

describe('audit log (ROADMAP goal 70)', () => {
  it('auditDiff lists changed fields only and redacts PII values', () => {
    expect(auditDiff(
      { name: 'Ada', email: 'a@x.io', plan: 'free', balance: Money.of('1', 'EUR') },
      { name: 'Ada', email: 'b@x.io', plan: 'pro', balance: Money.of('1', 'EUR') },
      ['email'],
    )).toEqual({ email: { from: REDACTED, to: REDACTED }, plan: { from: 'free', to: 'pro' } });
  });

  it('every action records actor, action, target and diff automatically, with PII redacted', async () => {
    const sink = new MemoryAuditSink();
    const log = createAuditLog({ sinks: [sink], now: () => new Date('2026-01-01T00:00:00Z') });
    const db = new Map([['c1', { id: 'c1', name: 'Ada', email: 'ada@old.io', plan: 'free' }]]);
    const update = action(
      {
        name: 'customers.update',
        input: Customer,
        audit: { log, before: async () => db.get('c1') ?? null },
      },
      async (input) => {
        const next = { ...db.get('c1')!, ...input };
        db.set('c1', next);
        return next;
      },
    );
    const r = await update.run({ name: 'Ada', email: 'ada@new.io', plan: 'pro' }, { user: { id: 'admin-7' }, tenant: tenantScope('acme') });
    expect(r.ok).toBe(true);
    expect(sink.events).toHaveLength(1);
    const e = sink.events[0];
    expect(e).toMatchObject({
      seq: 1, at: '2026-01-01T00:00:00.000Z', actor: 'admin-7', tenant: 'acme',
      action: 'customers.update', target: 'customers/c1', outcome: 'success',
      diff: { email: { from: REDACTED, to: REDACTED }, plan: { from: 'free', to: 'pro' } },
    });
    expect(JSON.stringify(sink.events)).not.toContain('ada@');
    expect(Object.isFrozen(e)).toBe(true);

    const invalid = await update.run({ email: 'not-an-email' }, { user: { id: 'admin-7' } });
    expect(invalid.ok).toBe(false);
    expect(sink.events[1]).toMatchObject({ action: 'customers.update', outcome: 'invalid', actor: 'admin-7' });
  });

  it('a change-password action never writes the password into the log, with or without .pii()', async () => {
    const sink = new MemoryAuditSink();
    const log = createAuditLog({ sinks: [sink] });
    const ChangePassword = defineSchema('accounts', {
      id: f.id(),
      new_password: f.string({ max: 200 }),
      api_token: f.string({ max: 200 }),
      name: f.string({ max: 120 }),
    });
    // The handler returns nothing, so the input itself is diffed.
    const change = action({ name: 'accounts.changePassword', input: ChangePassword, audit: { log } }, async () => undefined);
    const r = await change.run(
      { id: 'a1', new_password: 'correct horse battery staple', api_token: 'tok_live_123', name: 'Project X' },
      { user: { id: 'u1' } },
    );
    expect(r.ok).toBe(true);
    const logged = JSON.stringify(sink.events);
    expect(logged).not.toContain('correct horse');
    expect(logged).not.toContain('tok_live_123');
    expect(sink.events[0].diff).toMatchObject({
      new_password: { from: null, to: REDACTED },
      api_token: { from: null, to: REDACTED },
      // A plain `name` stays readable in diffs.
      name: { from: null, to: 'Project X' },
    });
  });

  it('records failures as errors and supports multiple sinks; meta PII keys are redacted', async () => {
    const a = new MemoryAuditSink();
    const b: unknown[] = [];
    const log = createAuditLog({ sinks: [a, { write: (ev) => { b.push(ev); } }] });
    const boom = action({ name: 'x.fail', audit: { log } }, async () => { throw new Error('db down'); });
    await expect(boom.run({}, { user: { id: 'u' } })).rejects.toThrow('db down');
    expect(a.events[0].outcome).toBe('error');
    expect(b).toHaveLength(1);
    const ev = await log.record({ actor: 'u', action: 'login', outcome: 'success', meta: { ip_hash: 'abc', email: 'x@y.z' } });
    expect(ev.meta).toEqual({ ip_hash: 'abc', email: REDACTED });
  });

  it('a failed sink write does not advance the chain, and the caller diff is not mutated (PJK-8)', async () => {
    const stored: AuditEvent[] = [];
    let fail = false;
    const log = createAuditLog({
      sinks: [{ write: (ev) => { if (fail) throw new Error('disk full'); stored.push(ev); } }],
    });
    await log.record({ actor: 'u', action: 'a.one', outcome: 'success' });
    fail = true;
    await expect(log.record({ actor: 'u', action: 'a.two', outcome: 'success' })).rejects.toThrow('disk full');
    fail = false;
    const diff = { password: { from: 'old', to: 'new' }, status: { from: 'a', to: 'b' } };
    const third = await log.record({ actor: 'u', action: 'a.three', outcome: 'success', diff });
    expect(third.seq).toBe(2);
    expect(stored.map((e) => e.seq)).toEqual([1, 2]);
    expect(verifyAuditChain(stored).ok).toBe(true);
    expect(third.diff?.password).toEqual({ from: REDACTED, to: REDACTED });
    expect(diff.password).toEqual({ from: 'old', to: 'new' });
  });

  it('bridges the framework action endpoint hook (plain serverAction calls) without logging the client IP', async () => {
    const sink = new MemoryAuditSink();
    const hook = actionAuditHook(createAuditLog({ sinks: [sink] }), { actor: () => 'u9' });
    hook({ actionId: 'todos/actions#add', kind: 'action', clientIdentifier: '203.0.113.7', ok: true, status: 200, durationMs: 4 });
    hook({ actionId: 'x', kind: 'unknown', clientIdentifier: '203.0.113.7', ok: false, status: 404, durationMs: 0 });
    hook({ actionId: 'y', kind: 'server-fn', clientIdentifier: '203.0.113.7', ok: false, status: 500, durationMs: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(sink.events.map((e) => [e.actor, e.action, e.outcome])).toEqual([
      ['u9', 'rpc:todos/actions#add', 'success'], ['u9', 'rpc:x', 'denied'], ['u9', 'rpc:y', 'error'],
    ]);
    expect(JSON.stringify(sink.events)).not.toContain('203.0.113.7');
  });
});
