/**
 * Real-time updates over WebSocket (ROADMAP-2 goal 137) with the same
 * checks as HTTP: every subscription is authenticated (again, so a revoked
 * session stops at its next subscribe), checked against the channel's
 * permission, and bound to the tenant of the session. A client never names
 * a tenant it does not belong to: a `tenant` that differs from the
 * session's is refused, and `publish(scope, …)` reaches only subscribers of
 * that tenant.
 *
 * ```ts
 * // server
 * export const live = createRealtime({ authenticate: (req) => sessionFromHeaders(req.headers), permissions, channels: { orders: { permission: 'orders.read' } } });
 * // app/ws/live/route.ts:  export default live.route;
 * // after a write:          live.publish(scope, 'orders', { id });
 * // client
 * const conn = connectRealtime('/ws/live'); conn.subscribe('orders', (msg) => queryCache.invalidateTags(['orders']));
 * ```
 *
 * Wire protocol (JSON text frames):
 *   client → `{ type: 'subscribe' | 'unsubscribe', channel, tenant? }`
 *   server → `{ type: 'subscribed', channel }`, `{ type: 'message', channel, data }`,
 *            `{ type: 'error', channel?, code: 'unauthorized' | 'forbidden' | 'unknown_channel' | 'bad_request' | 'too_many' }`
 */

import type { Actor, Permissions } from './permissions';
import type { TenantScope } from './tenancy';

/** The structural socket `pledge start` hands to a ws route (server `ws-upgrade.ts`). */
export interface RealtimeSocket {
  id: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  meta: { url: URL; headers: Record<string, string>; query: Record<string, string> };
}

export interface RealtimeIdentity {
  user: Actor & { id: string };
  /** The session's tenant; omit for apps without tenants. */
  tenant?: TenantScope;
}

export interface RealtimeChannel<P extends string> {
  /** Permission required to subscribe (checked with `permissions.can`). */
  permission?: P;
}

export interface RealtimeOptions<P extends string, C extends string> {
  /** Resolve the session from the upgrade request — the same function your HTTP handlers use. `null` = not signed in. */
  authenticate: (req: { headers: Record<string, string>; query: Record<string, string> }) => RealtimeIdentity | null | Promise<RealtimeIdentity | null>;
  permissions?: Permissions<P>;
  channels: Record<C, RealtimeChannel<P>>;
  /** Subscriptions per connection (default 32). */
  maxSubscriptions?: number;
  /** Max inbound frame size in characters (default 4096). */
  maxMessageLength?: number;
}

export interface Realtime<C extends string> {
  /** The ws route handler: `export default live.route` in `app/ws/<name>/route.ts`. */
  route: {
    onOpen(ws: RealtimeSocket): Promise<void>;
    onMessage(ws: RealtimeSocket, msg: { type: 'text' | 'binary'; data: string | ArrayBuffer }): void;
    onClose(ws: RealtimeSocket): void;
  };
  /** Sends `data` to the subscribers of `channel` in `scope`'s tenant only. Returns how many received it. */
  publish(scope: TenantScope | null, channel: C, data: unknown): number;
  /** Subscribers of `channel` in a tenant (for tests and metrics). */
  subscriberCount(scope: TenantScope | null, channel: C): number;
}

const NO_TENANT = '\u0000';
const CLOSE_UNAUTHORIZED = 4001;

interface Conn {
  ws: RealtimeSocket;
  identity: RealtimeIdentity | null;
  ready: Promise<void>;
  subs: Set<string>;
  queue: Promise<void>;
}

export function createRealtime<P extends string, const C extends string>(options: RealtimeOptions<P, C>): Realtime<C> {
  const maxSubs = options.maxSubscriptions ?? 32;
  const maxLen = options.maxMessageLength ?? 4096;
  const conns = new Map<string, Conn>();
  /** `${tenant}\u0000${channel}` → socket ids. */
  const topics = new Map<string, Set<string>>();
  const topicKey = (tenant: string, channel: string) => `${tenant}\u0000${channel}`;

  const send = (ws: RealtimeSocket, msg: unknown) => {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket closing */
    }
  };

  const authenticate = async (ws: RealtimeSocket): Promise<RealtimeIdentity | null> => {
    try {
      const id = await options.authenticate({ headers: ws.meta.headers, query: ws.meta.query });
      return id && id.user && typeof id.user.id === 'string' && id.user.id ? id : null;
    } catch {
      return null;
    }
  };

  const drop = (conn: Conn) => {
    for (const key of conn.subs) {
      const set = topics.get(key);
      set?.delete(conn.ws.id);
      if (set && set.size === 0) topics.delete(key);
    }
    conn.subs.clear();
  };

  async function handle(conn: Conn, text: string): Promise<void> {
    let msg: { type?: unknown; channel?: unknown; tenant?: unknown };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return send(conn.ws, { type: 'error', code: 'bad_request' });
    }
    if (!msg || typeof msg !== 'object' || typeof msg.channel !== 'string') return send(conn.ws, { type: 'error', code: 'bad_request' });
    const channel = msg.channel;
    if (!Object.prototype.hasOwnProperty.call(options.channels, channel)) return send(conn.ws, { type: 'error', channel, code: 'unknown_channel' });

    if (msg.type === 'unsubscribe') {
      const tenant = conn.identity?.tenant?.tenantId ?? NO_TENANT;
      const key = topicKey(tenant, channel);
      conn.subs.delete(key);
      topics.get(key)?.delete(conn.ws.id);
      return;
    }
    if (msg.type !== 'subscribe') return send(conn.ws, { type: 'error', channel, code: 'bad_request' });

    // Same checks as an HTTP request, at the time of the request: the
    // session is resolved again (a revoked or demoted session stops here).
    const identity = await authenticate(conn.ws);
    if (!identity) {
      drop(conn);
      send(conn.ws, { type: 'error', channel, code: 'unauthorized' });
      conn.ws.close(CLOSE_UNAUTHORIZED, 'Authentication required');
      return;
    }
    if (conn.identity && (identity.user.id !== conn.identity.user.id || identity.tenant?.tenantId !== conn.identity.tenant?.tenantId)) {
      // The session now belongs to someone else: start over.
      drop(conn);
    }
    conn.identity = identity;
    const tenant = identity.tenant?.tenantId ?? NO_TENANT;
    if (msg.tenant !== undefined && msg.tenant !== identity.tenant?.tenantId) {
      return send(conn.ws, { type: 'error', channel, code: 'forbidden' });
    }
    const def = options.channels[channel as C];
    if (def.permission) {
      if (!options.permissions || !options.permissions.can(identity.user, def.permission)) {
        return send(conn.ws, { type: 'error', channel, code: 'forbidden' });
      }
    }
    const key = topicKey(tenant, channel);
    if (!conn.subs.has(key) && conn.subs.size >= maxSubs) return send(conn.ws, { type: 'error', channel, code: 'too_many' });
    conn.subs.add(key);
    let set = topics.get(key);
    if (!set) topics.set(key, (set = new Set()));
    set.add(conn.ws.id);
    send(conn.ws, { type: 'subscribed', channel });
  }

  return {
    route: {
      async onOpen(ws) {
        const conn: Conn = { ws, identity: null, ready: Promise.resolve(), subs: new Set(), queue: Promise.resolve() };
        conns.set(ws.id, conn);
        conn.ready = (async () => {
          conn.identity = await authenticate(ws);
          if (!conn.identity) {
            conns.delete(ws.id);
            ws.close(CLOSE_UNAUTHORIZED, 'Authentication required');
          }
        })();
        await conn.ready;
      },
      onMessage(ws, msg) {
        const conn = conns.get(ws.id);
        if (!conn) return;
        if (msg.type !== 'text' || typeof msg.data !== 'string' || msg.data.length > maxLen) {
          send(ws, { type: 'error', code: 'bad_request' });
          return;
        }
        const text = msg.data;
        // One message at a time per connection, after the open check.
        conn.queue = conn.queue.then(() => conn.ready).then(() => (conns.has(ws.id) ? handle(conn, text) : undefined)).catch(() => undefined);
      },
      onClose(ws) {
        const conn = conns.get(ws.id);
        if (conn) drop(conn);
        conns.delete(ws.id);
      },
    },
    publish(scope, channel, data) {
      const set = topics.get(topicKey(scope?.tenantId ?? NO_TENANT, channel));
      if (!set) return 0;
      const frame = JSON.stringify({ type: 'message', channel, data });
      let n = 0;
      for (const id of set) {
        const conn = conns.get(id);
        if (!conn) continue;
        try {
          conn.ws.send(frame);
          n++;
        } catch {
          /* isolate per-socket failures */
        }
      }
      return n;
    },
    subscriberCount(scope, channel) {
      return topics.get(topicKey(scope?.tenantId ?? NO_TENANT, channel))?.size ?? 0;
    },
  };
}

// ── Client ─────────────────────────────────────────────────────────────────

export interface RealtimeConnection {
  /** Subscribe to a channel; returns an unsubscribe function. `onError` receives refusals (`forbidden`, …). */
  subscribe(channel: string, onMessage: (data: unknown) => void, onError?: (code: string) => void): () => void;
  /** Resolves once the server confirmed the subscription, rejects with the refusal code. */
  ready(channel: string): Promise<void>;
  close(): void;
}

/**
 * Browser client for `createRealtime`. `url` is a same-origin path
 * (`/ws/live`); the session cookie authenticates the upgrade.
 */
export function connectRealtime(url: string, opts: { WebSocket?: typeof WebSocket; origin?: string } = {}): RealtimeConnection {
  if (!url.startsWith('/') || url.startsWith('//')) throw new Error('connectRealtime: url must be a same-origin path');
  const WS = opts.WebSocket ?? WebSocket;
  const origin = opts.origin ?? (typeof location !== 'undefined' ? location.origin : 'http://localhost');
  const wsUrl = origin.replace(/^http/, 'ws') + url;
  const listeners = new Map<string, Set<{ onMessage: (d: unknown) => void; onError?: (c: string) => void }>>();
  const waiting = new Map<string, { ok: () => void; fail: (e: Error) => void }>();
  const readiness = new Map<string, Promise<void>>();
  const socket = new WS(wsUrl);
  const opened = new Promise<void>((ok) => socket.addEventListener('open', () => ok(), { once: true }));
  const settle = (channel: string, err?: string) => {
    const w = waiting.get(channel);
    waiting.delete(channel);
    if (w && err) w.fail(new Error(err));
    else w?.ok();
  };
  socket.addEventListener('message', (ev: MessageEvent) => {
    let msg: { type?: string; channel?: string; data?: unknown; code?: string };
    try {
      msg = JSON.parse(String(ev.data)) as typeof msg;
    } catch {
      return;
    }
    const ch = msg.channel ?? '';
    if (msg.type === 'message') for (const l of listeners.get(ch) ?? []) l.onMessage(msg.data);
    else if (msg.type === 'subscribed') settle(ch);
    else if (msg.type === 'error') {
      for (const l of listeners.get(ch) ?? []) l.onError?.(msg.code ?? 'error');
      settle(ch, msg.code ?? 'error');
    }
  });
  socket.addEventListener('close', () => {
    for (const ch of [...waiting.keys()]) settle(ch, 'closed');
  });
  const sendJson = (m: unknown) => void opened.then(() => socket.send(JSON.stringify(m)));
  return {
    subscribe(channel, onMessage, onError) {
      let set = listeners.get(channel);
      if (!set) {
        listeners.set(channel, (set = new Set()));
        const p = new Promise<void>((ok, fail) => waiting.set(channel, { ok, fail }));
        p.catch(() => undefined);
        readiness.set(channel, p);
        sendJson({ type: 'subscribe', channel });
      }
      const entry = { onMessage, onError };
      set.add(entry);
      return () => {
        set.delete(entry);
        if (set.size === 0) {
          listeners.delete(channel);
          readiness.delete(channel);
          sendJson({ type: 'unsubscribe', channel });
        }
      };
    },
    ready(channel) {
      return readiness.get(channel) ?? Promise.reject(new Error('not subscribed'));
    },
    close: () => socket.close(),
  };
}
