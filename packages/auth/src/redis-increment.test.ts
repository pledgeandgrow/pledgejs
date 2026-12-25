import { afterEach, describe, expect, it, vi } from 'vitest';
import { INCREMENT_LUA } from './index';
import { resolveSessionStore } from './session-factory';

afterEach(() => { vi.doUnmock('ioredis'); });

describe("the 'redis' store adds in one step (goal 519)", () => {
  it('runs the script on the key, with its life and whether to extend it', async () => {
    const calls: unknown[][] = [];
    vi.doMock('ioredis', () => ({ default: class { eval(...args: unknown[]) { calls.push(args); return Promise.resolve(calls.length); } } }));
    const store = await resolveSessionStore('redis');
    expect(await store.increment!('k', 1500.7)).toBe(1);
    expect(await store.increment!('k', 0, true)).toBe(2);
    expect(calls).toEqual([[INCREMENT_LUA, 1, 'k', '1500', '0'], [INCREMENT_LUA, 1, 'k', '1', '1']]);
  });
});
