import { describe, expect, it } from 'vitest';
import { Money, sql } from '@pledgestack/kit';
import { decideRefund, getOrder, getRefund, listRefunds, refundableAmount, requestRefund, TwoPersonRuleError } from '../app/lib/refunds';
import { testDb } from './fixture';

const usd = (minor: number) => Money.fromMinor(minor, 'USD');
const ADA = { id: 'stf_ada' };
const GRACE = { id: 'stf_grace' };
const SAM = { id: 'stf_sam' };

describe('refund requests', () => {
  it('reserves the amount while pending and refuses over-refunds', async () => {
    const { db } = await testDb({ seed: true });
    const order = (await getOrder(db, 'ord_1003'))!;
    const before = await refundableAmount(db, order);
    expect(before.equals(order.total)).toBe(true);
    await requestRefund(db, SAM, { order_id: order.id, amount: usd(500), reason: 'goodwill' });
    expect((await refundableAmount(db, order)).equals(order.total.sub(usd(500)))).toBe(true);
    await expect(requestRefund(db, SAM, { order_id: order.id, amount: order.total, reason: 'too much' })).rejects.toMatchObject({ status: 409 });
    await expect(requestRefund(db, SAM, { order_id: order.id, amount: usd(0), reason: 'zero' })).rejects.toMatchObject({ status: 422 });
    await expect(requestRefund(db, SAM, { order_id: order.id, amount: Money.fromMinor(100, 'EUR'), reason: 'eur' })).rejects.toMatchObject({ status: 422 });
    await expect(requestRefund(db, SAM, { order_id: 'ord_nope', amount: usd(1), reason: 'missing' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('two-person rule', () => {
  it('the requester cannot decide their own refund, someone else can', async () => {
    const { db } = await testDb({ seed: true });
    const r = await requestRefund(db, ADA, { order_id: 'ord_1003', amount: usd(700), reason: 'late delivery' });
    await expect(decideRefund(db, ADA, { id: r.id, decision: 'approve' })).rejects.toBeInstanceOf(TwoPersonRuleError);
    await expect(decideRefund(db, ADA, { id: r.id, decision: 'reject' })).rejects.toBeInstanceOf(TwoPersonRuleError);
    expect((await getRefund(db, r.id))!.status).toBe('pending');

    const { refund, order } = await decideRefund(db, GRACE, { id: r.id, decision: 'approve', note: 'ok' });
    expect(refund.status).toBe('approved');
    expect(refund.decided_by).toBe('stf_grace');
    expect(order.refunded.equals(usd(700))).toBe(true);
    expect(order.status).toBe('partially_refunded');
  });

  it('the database refuses a self-approval even if the app check were bypassed', async () => {
    const { db } = await testDb({ seed: true });
    await expect(db.execute(sql`UPDATE refunds SET status = 'approved', decided_by = requested_by, decided_at = '2026-01-01' WHERE id = 'ref_seed_1'`)).rejects.toThrow(/CHECK constraint/);
    await expect(db.execute(sql`UPDATE refunds SET status = 'approved' WHERE id = 'ref_seed_1'`)).rejects.toThrow(/CHECK constraint/);
  });

  it('a refund is decided once; a full refund marks the order refunded', async () => {
    const { db } = await testDb({ seed: true });
    const order = (await getOrder(db, 'ord_1002'))!;
    const r = await requestRefund(db, SAM, { order_id: order.id, amount: order.total, reason: 'full refund' });
    await decideRefund(db, ADA, { id: r.id, decision: 'approve' });
    await expect(decideRefund(db, GRACE, { id: r.id, decision: 'reject' })).rejects.toMatchObject({ status: 409 });
    const after = (await getOrder(db, order.id))!;
    expect(after.status).toBe('refunded');
    expect((await refundableAmount(db, after)).isZero()).toBe(true);
  });

  it('two approvers racing: exactly one decision wins', async () => {
    const { db } = await testDb({ seed: true });
    const results = await Promise.allSettled([
      decideRefund(db, ADA, { id: 'ref_seed_1', decision: 'approve' }),
      decideRefund(db, GRACE, { id: 'ref_seed_1', decision: 'reject' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const order = (await getOrder(db, 'ord_1001'))!;
    const refund = (await getRefund(db, 'ref_seed_1'))!;
    expect(order.refunded.equals(refund.status === 'approved' ? refund.amount : usd(0))).toBe(true);
  });

  it('lists the queue with requester and decider names', async () => {
    const { db } = await testDb({ seed: true });
    const pending = await listRefunds(db, 'pending');
    expect(pending.map((r) => r.id).sort()).toEqual(['ref_seed_1', 'ref_seed_2']);
    expect(pending[0].requested_by_name).toBe('Sam Support');
    expect(pending[0].decided_by_name).toBeNull();
  });
});
