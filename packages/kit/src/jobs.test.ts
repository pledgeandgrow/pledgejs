import { describe, expect, it } from 'vitest';
import { backoffDelay, createQueue, memoryJobBackend } from './jobs';

describe('job() queue (ROADMAP goal 74)', () => {
  it('computes exponential backoff with a cap', () => {
    expect([1, 2, 3, 4].map((a) => backoffDelay(a, { baseDelayMs: 100 }))).toEqual([100, 200, 400, 800]);
    expect(backoffDelay(30, { baseDelayMs: 1000, maxDelayMs: 5000 })).toBe(5000);
  });

  it('retries a failing job with exponential backoff, then succeeds', async () => {
    let t = 0;
    const q = createQueue({ now: () => t });
    const attempts: number[] = [];
    const send = q.job<{ to: string }>('send', (p, j) => {
      attempts.push(t);
      if (j.attempts < 3) throw new Error(`fail ${j.attempts}`);
      expect(p.to).toBe('a@x.io');
    }, { attempts: 5, baseDelayMs: 100 });
    const id = await send.enqueue({ to: 'a@x.io' });
    await q.drain();
    expect(attempts).toEqual([0]);
    t = 99; await q.drain();
    expect(attempts).toHaveLength(1);
    t = 100; await q.drain();
    t = 300; await q.drain();
    expect(attempts).toEqual([0, 100, 300]);
    expect((await q.backend.get(id))?.status).toBe('done');
  });

  it('marks a job failed after exhausting attempts (dead letter)', async () => {
    let t = 0;
    const errors: string[] = [];
    const q = createQueue({ now: () => t, onError: (_j, e) => errors.push((e as Error).message) });
    const j = q.job('boom', () => { throw new Error('nope'); }, { attempts: 2, baseDelayMs: 10 });
    const id = await j.enqueue(null);
    await q.drain(); t = 10; await q.drain(); t = 1000; await q.drain();
    expect(await q.backend.get(id)).toMatchObject({ status: 'failed', attempts: 2, lastError: 'nope' });
    expect(errors).toEqual(['nope', 'nope']);
  });

  it('supports delayed jobs, rejects duplicate names and fails unknown jobs', async () => {
    let t = 0;
    const backend = memoryJobBackend();
    const q = createQueue({ now: () => t, backend });
    const ran: string[] = [];
    const later = q.job<string>('later', (p) => { ran.push(p); });
    await later.enqueue('x', { delayMs: 500 });
    await q.drain();
    expect(ran).toEqual([]);
    t = 500; await q.drain();
    expect(ran).toEqual(['x']);
    expect(() => q.job('later', () => {})).toThrow(/already registered/);
    await backend.push({ id: 'orphan', name: 'ghost', payload: null, attempts: 0, maxAttempts: 3, runAt: 0, status: 'pending' });
    await q.drain();
    expect((await backend.get('orphan'))?.status).toBe('failed');
  });
});
