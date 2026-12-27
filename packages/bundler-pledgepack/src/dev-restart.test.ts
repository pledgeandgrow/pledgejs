import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { attachCrashHandler } from './dev-restart';

function fakeChild(pid: number | undefined): ChildProcess {
  return Object.assign(new EventEmitter(), { pid }) as unknown as ChildProcess;
}

afterEach(() => vi.useRealTimers());

describe('dev server respawn (bug 32)', () => {
  it('a respawned child that fails to launch is reported, not an unhandled error', () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    const children: ChildProcess[] = [];
    const ctx = {
      stopped: () => false,
      respawn: () => {
        const c = fakeChild(undefined);
        children.push(c);
        return c;
      },
      maxRestarts: 2,
      state: { restarts: 0 },
      log: { error: (m: string) => errors.push(m) },
    };
    const first = fakeChild(123);
    attachCrashHandler(first, ctx);
    first.emit('exit', 1, null);
    vi.advanceTimersByTime(1000);
    expect(children).toHaveLength(1);
    // Without an 'error' listener this emit would throw.
    expect(() => children[0].emit('error', Object.assign(new Error('spawn pledge ENOENT'), { code: 'ENOENT' }))).not.toThrow();
    expect(errors.at(-1)).toMatch(/failed to launch \(spawn pledge ENOENT\).*restarting/);
    vi.advanceTimersByTime(2000);
    expect(children).toHaveLength(2);
    children[1].emit('error', new Error('spawn pledge ENOENT'));
    expect(errors.at(-1)).toMatch(/giving up/);
    vi.advanceTimersByTime(60_000);
    expect(children).toHaveLength(2);
  });

  it('does nothing after stop()', () => {
    const respawn = vi.fn();
    const p = fakeChild(1);
    attachCrashHandler(p, { stopped: () => true, respawn, maxRestarts: 5, state: { restarts: 0 }, log: { error: () => {} } });
    p.emit('exit', 0, null);
    expect(() => p.emit('error', new Error('x'))).not.toThrow();
    expect(respawn).not.toHaveBeenCalled();
  });
});
