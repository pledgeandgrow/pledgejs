import { describe, it, expect } from 'vitest';
import { createAuthenticatedWSRoute, getWSUserId } from './auth';
import type { PledgeWebSocket } from './index';

function fakeWs(id = 'ws1'): PledgeWebSocket {
  return {
    id,
    send: () => {},
    sendBinary: () => {},
    close: () => {},
    broadcast: () => {},
    broadcastBinary: () => {},
    subscribe: () => {},
    unsubscribe: () => {},
    publish: () => {},
    meta: { url: new URL('ws://localhost/ws/x'), headers: {}, query: {} },
  };
}

describe('createAuthenticatedWSRoute — close during authenticate (bug 15)', () => {
  it('does not register or open a socket that closed while authenticate() was pending', async () => {
    let release!: (v: string) => void;
    let opened = 0;
    const route = createAuthenticatedWSRoute(
      { onOpen: () => { opened++; } },
      { authenticate: () => new Promise<string>((r) => { release = r; }) },
    );
    const ws = fakeWs();
    const opening = route.onOpen?.(ws);
    route.onClose?.(ws, 1001, 'gone');
    release('user-1');
    await opening;
    expect(opened).toBe(0);
    expect(getWSUserId(ws)).toBeNull();
  });

  it('still opens a socket that stays connected', async () => {
    let opened = 0;
    const route = createAuthenticatedWSRoute(
      { onOpen: () => { opened++; } },
      { authenticate: async () => 'user-1' },
    );
    const ws = fakeWs();
    await route.onOpen?.(ws);
    expect(opened).toBe(1);
    expect(getWSUserId(ws)).toBe('user-1');
  });
});
