// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createWsUpgradeHandler } from '../../server/src/ws-upgrade';
import { connectRealtime, createRealtime, type RealtimeConnection, type RealtimeIdentity } from './realtime';
import { definePermissions } from './permissions';
import { tenantScope } from './tenancy';

/**
 * ROADMAP-2 goal 137: ws subscriptions get the same auth, permission and
 * tenant checks as HTTP. Real HTTP server, the production upgrade handler
 * (`pledge start`'s `createWsUpgradeHandler`, real `ws`), Node's WebSocket client.
 */
const permissions = definePermissions({ permissions: ['orders.read', 'audit.read'] as const, roles: { clerk: ['orders.read'], admin: ['*'], guest: [] } });
const A = tenantScope('tenant-a');
const B = tenantScope('tenant-b');
const sessions = new Map<string, RealtimeIdentity>([
  ['alice', { user: { id: 'alice', roles: ['clerk'] }, tenant: A }],
  ['bob', { user: { id: 'bob', roles: ['admin'] }, tenant: B }],
  ['carol', { user: { id: 'carol', roles: ['guest'] }, tenant: A }],
  ['dave', { user: { id: 'dave', roles: ['clerk'] }, tenant: A }],
]);
const live = createRealtime({
  authenticate: ({ query }) => sessions.get(query.token ?? '') ?? null,
  permissions,
  channels: { orders: { permission: 'orders.read' }, audit: { permission: 'audit.read' }, news: {} },
});

let server: Server;
let origin = '';
const open: RealtimeConnection[] = [];
const connect = (token: string) => {
  const c = connectRealtime(`/ws/live?token=${token}`, { origin });
  open.push(c);
  return c;
};
const collect = (c: RealtimeConnection, channel: string) => {
  const got: unknown[] = [];
  c.subscribe(channel, (d) => got.push(d));
  return got;
};
const tick = () => new Promise((r) => setTimeout(r, 100));

beforeAll(async () => {
  const upgrade = createWsUpgradeHandler({ routes: { '/ws/live': live.route } });
  server = createServer((_q, res) => res.end());
  server.on('upgrade', (req, socket, head) => void upgrade(req, socket, head));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  for (const c of open) c.close();
  await new Promise<void>((ok) => server.close(() => ok()));
});

describe('real-time subscriptions (goal 137)', () => {
  it('delivers a tenant\'s events only to that tenant; a cross-tenant subscription is refused', async () => {
    const alice = connect('alice');
    const bob = connect('bob');
    const aliceGot = collect(alice, 'orders');
    const bobGot = collect(bob, 'orders');
    await Promise.all([alice.ready('orders'), bob.ready('orders')]);

    // Bob (tenant B, admin) asks for tenant A's channel explicitly: refused.
    const raw = new WebSocket(`${origin.replace('http', 'ws')}/ws/live?token=bob`);
    open.push({ close: () => raw.close() } as RealtimeConnection);
    const replies: Array<{ type: string; code?: string }> = [];
    raw.addEventListener('message', (e) => replies.push(JSON.parse(String(e.data))));
    await new Promise((ok) => raw.addEventListener('open', ok, { once: true }));
    raw.send(JSON.stringify({ type: 'subscribe', channel: 'orders', tenant: 'tenant-a' }));
    raw.send(JSON.stringify({ type: 'subscribe', channel: 'orders\u0000tenant-a' }));
    raw.send(JSON.stringify({ type: 'subscribe', channel: '__proto__' }));
    await tick();
    expect(replies).toEqual([
      { type: 'error', channel: 'orders', code: 'forbidden' },
      { type: 'error', channel: 'orders\u0000tenant-a', code: 'unknown_channel' },
      { type: 'error', channel: '__proto__', code: 'unknown_channel' },
    ]);

    expect(live.subscriberCount(A, 'orders')).toBe(1);
    expect(live.subscriberCount(B, 'orders')).toBe(1);
    expect(live.publish(A, 'orders', { id: 'a-1' })).toBe(1);
    expect(live.publish(B, 'orders', { id: 'b-1' })).toBe(1);
    await tick();
    expect(aliceGot).toEqual([{ id: 'a-1' }]);
    expect(bobGot).toEqual([{ id: 'b-1' }]);
    expect(replies.filter((r) => r.type === 'message')).toEqual([]);
  });

  it('checks the channel permission like an HTTP handler would', async () => {
    const carol = connect('carol');
    carol.subscribe('orders', () => undefined);
    await expect(carol.ready('orders')).rejects.toThrow('forbidden');
    const alice = connect('alice');
    alice.subscribe('audit', () => undefined);
    await expect(alice.ready('audit')).rejects.toThrow('forbidden');
    carol.subscribe('news', () => undefined);
    await expect(carol.ready('news')).resolves.toBeUndefined();
  });

  it('refuses unauthenticated sockets and re-checks the session on every subscribe', async () => {
    const anon = connect('nobody');
    anon.subscribe('news', () => undefined);
    await expect(anon.ready('news')).rejects.toThrow();
    const dave = connect('dave');
    const got = collect(dave, 'orders');
    await dave.ready('orders');
    // Dave is demoted (his sessions are revoked, goal 142): the next subscribe
    // is refused and the socket is closed, dropping his existing subscription.
    sessions.delete('dave');
    dave.subscribe('news', () => undefined);
    await expect(dave.ready('news')).rejects.toThrow('unauthorized');
    await tick();
    live.publish(A, 'orders', { id: 'a-2' });
    await tick();
    expect(got).toEqual([]);
  });
});
