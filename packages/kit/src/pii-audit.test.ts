/** ROADMAP goal 60: pii()-marked values never reach an audit sink. */
import { describe, expect, it } from 'vitest';
import { pii, markPiiFields } from 'pledgestack-shared';
import { auditDiff, createAuditLog, MemoryAuditSink, REDACTED } from './audit';
import { defineSchema, f } from './schema';

const User = defineSchema('users', { id: f.id(), email: f.email().pii(), plan: f.string() });

describe('goal 60: audit log redacts PII markers', () => {
  it('diff values marked pii() are redacted even without the pii key list', async () => {
    const sink = new MemoryAuditSink();
    const log = createAuditLog({ sinks: [sink] });
    const before = markPiiFields({ id: 'u1', email: 'old@x.io', plan: 'free' }, User.piiFields);
    const after = markPiiFields({ id: 'u1', email: 'new@x.io', plan: 'pro' }, User.piiFields);
    const diff = auditDiff(before, after);
    expect(diff.email).toEqual({ from: REDACTED, to: REDACTED });
    await log.record({ actor: 'admin', action: 'users.update', outcome: 'success', diff, meta: { note: pii('called the customer at home'), reason: 'upgrade' } });
    const [event] = sink.events;
    expect(event.meta).toEqual({ note: REDACTED, reason: 'upgrade' });
    expect(JSON.stringify(event)).not.toMatch(/old@x\.io|new@x\.io|at home/);
  });

  it('a raw diff carrying pii() values is redacted at record time', async () => {
    const sink = new MemoryAuditSink();
    const log = createAuditLog({ sinks: [sink] });
    await log.record({ actor: null, action: 'x', outcome: 'success', diff: { phone: { from: pii('1'), to: pii('2') } } });
    expect(sink.events[0].diff).toEqual({ phone: { from: REDACTED, to: REDACTED } });
  });
});
