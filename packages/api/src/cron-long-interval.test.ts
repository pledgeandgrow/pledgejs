import { afterEach, describe, expect, it, vi } from 'vitest';
import { CronScheduler } from './cron';

/** 2026-12-17 audit: every-30-days exceeded setInterval's limit and ran every 1 ms. */
describe('CronScheduler: intervals beyond 2^31-1 ms', () => {
  afterEach(() => vi.useRealTimers());

  it('every-30-days fires once per 30 days, not every millisecond', async () => {
    vi.useFakeTimers();
    const handler = vi.fn(async () => {});
    const sched = new CronScheduler({ autoStart: true });
    sched.register({ name: 'monthly', schedule: 'every-30-days', handler });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(handler).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30 * 24 * 60 * 60 * 1000);
    expect(handler).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30 * 24 * 60 * 60 * 1000);
    expect(handler).toHaveBeenCalledTimes(2);
    sched.stopAll();
  });

  it('short intervals still repeat', async () => {
    vi.useFakeTimers();
    const handler = vi.fn(async () => {});
    const sched = new CronScheduler({ autoStart: true });
    sched.register({ name: 'freq', schedule: 'every-5-minutes', handler });
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(handler).toHaveBeenCalledTimes(3);
    sched.stopAll();
  });
});
