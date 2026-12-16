/**
 * Egress allowlist below HTTP: raw TCP and TLS sockets, UDP, and DNS.
 *
 * `installEgressAllowlist` guards `fetch` and `http(s).request`. A package
 * that wants to send data out can skip those: open a socket with `node:net`
 * or `node:tls`, send a datagram with `node:dgram`, or put the data in a
 * hostname and ask `node:dns` to resolve it. This closes those paths with
 * the same allowlist and the same per-route scope.
 *
 * - **TCP / TLS:** every outbound connection goes through
 *   `net.Socket.prototype.connect` (`net.connect`, `tls.connect`, HTTP/2,
 *   database and Redis drivers). A refused connection fails like an
 *   unreachable host: the socket is destroyed and emits `error`. Unix
 *   sockets and Windows named pipes are local IPC and are not checked.
 * - **UDP:** `dgram.Socket.prototype.send` and `.connect`.
 * - **DNS:** `dns.lookup`, `dns.resolve*`, `dns.reverse`, their
 *   `dns.promises` twins and both `Resolver` classes.
 *
 * This is a guard inside the process, not a sandbox: it stops code that
 * uses Node's public APIs. Under `pledge start`, Node's permission model
 * also refuses `process.binding` and worker threads, the two ways to reach
 * an unpatched copy of these APIs. The kernel-level boundary is
 * `pledge start --sandbox`.
 */

import dgram from 'node:dgram';
import dns from 'node:dns';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

/** Throws when the target is not allowed (the egress allowlist's own check). */
export type EgressCheck = (target: { hostname: string; port?: string | number }) => void;

type AnyFn = (this: unknown, ...args: unknown[]) => unknown;

/** Where a `socket.connect(...)` call goes, or null for local IPC (a pipe or Unix socket path). */
export function connectTarget(args: readonly unknown[]): { hostname: string; port?: string | number } | null {
  // `net.connect` normalises its arguments into one array before calling the method.
  const a = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  const first = a[0];
  if (first && typeof first === 'object') {
    const o = first as { path?: unknown; host?: unknown; port?: unknown };
    if (typeof o.path === 'string' && o.path) return null;
    const port = typeof o.port === 'number' || typeof o.port === 'string' ? o.port : undefined;
    return { hostname: typeof o.host === 'string' && o.host ? o.host : 'localhost', port };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null;
  if (typeof first === 'number' || typeof first === 'string') {
    return { hostname: typeof a[1] === 'string' && a[1] ? a[1] : 'localhost', port: first };
  }
  return { hostname: 'localhost' };
}

/** Where a `dgram` `send(...)` goes: `(msg, [offset, length,] [port,] [address,] [callback])`. */
export function datagramTarget(args: readonly unknown[]): { hostname: string; port?: number } | null {
  const rest = args.slice(1).filter((x) => typeof x !== 'function');
  const address = rest.find((x): x is string => typeof x === 'string');
  const numbers = rest.filter((x): x is number => typeof x === 'number');
  const port = numbers.length >= 3 ? numbers[2] : numbers.length === 1 ? numbers[0] : undefined;
  // No port and no address: a connected socket, already checked in connect().
  if (address === undefined && port === undefined) return null;
  return { hostname: address ?? 'localhost', port };
}

function lastCallback(args: readonly unknown[]): ((e: Error) => void) | undefined {
  for (let i = args.length - 1; i >= 0; i--) if (typeof args[i] === 'function') return args[i] as (e: Error) => void;
  return undefined;
}

const DNS_BY_NAME = [
  'lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr',
  'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'resolveTlsa', 'reverse',
] as const;

/**
 * Installs the guards. `check` is called with every target and throws to
 * refuse it. Returns a function that removes them.
 */
export function installSocketEgress(check: EgressCheck): () => void {
  const undo: Array<() => void> = [];
  const patch = (target: object, name: string, make: (orig: AnyFn) => AnyFn) => {
    const holder = target as Record<string, unknown>;
    const orig = holder[name];
    if (typeof orig !== 'function') return;
    const own = Object.prototype.hasOwnProperty.call(holder, name);
    holder[name] = make(orig as AnyFn);
    undo.push(() => {
      if (own) holder[name] = orig;
      else delete holder[name];
    });
  };
  const refusal = (target: { hostname: string; port?: string | number }): Error | null => {
    try {
      check(target);
      return null;
    } catch (err) {
      return err as Error;
    }
  };

  // ── TCP and TLS ──────────────────────────────────────────────────────────
  patch(net.Socket.prototype, 'connect', (orig) => function connect(this: unknown, ...args: unknown[]) {
    const target = connectTarget(args);
    const err = target ? refusal(target) : null;
    if (!err) return orig.apply(this, args);
    // Fail the way an unreachable host does, so callers' error handling applies.
    const socket = this as net.Socket;
    process.nextTick(() => socket.destroy(err));
    return socket;
  });

  // ── UDP ──────────────────────────────────────────────────────────────────
  patch(dgram.Socket.prototype, 'connect', (orig) => function connect(this: unknown, ...args: unknown[]) {
    const port = typeof args[0] === 'number' ? args[0] : undefined;
    const err = refusal({ hostname: typeof args[1] === 'string' && args[1] ? args[1] : 'localhost', port });
    if (err) throw err;
    return orig.apply(this, args);
  });
  patch(dgram.Socket.prototype, 'send', (orig) => function send(this: unknown, ...args: unknown[]) {
    const target = datagramTarget(args);
    const err = target ? refusal(target) : null;
    if (!err) return orig.apply(this, args);
    const cb = lastCallback(args);
    if (cb) process.nextTick(cb, err);
    else process.nextTick(() => (this as dgram.Socket).emit('error', err));
    return undefined;
  });

  // ── DNS ──────────────────────────────────────────────────────────────────
  // `lookup` of an IP literal sends no query (Node itself does it to bind a
  // UDP socket to 0.0.0.0), so there is nothing to refuse.
  const asks = (name: string, arg: unknown): arg is string => typeof arg === 'string' && !(name === 'lookup' && net.isIP(arg) !== 0);
  const callbackStyle = (name: string) => (orig: AnyFn): AnyFn => function guarded(this: unknown, ...args: unknown[]) {
    const err = asks(name, args[0]) ? refusal({ hostname: args[0] }) : null;
    if (!err) return orig.apply(this, args);
    const cb = lastCallback(args);
    if (!cb) throw err;
    process.nextTick(cb, err);
    return undefined;
  };
  const promiseStyle = (name: string) => (orig: AnyFn): AnyFn => function guarded(this: unknown, ...args: unknown[]) {
    const err = asks(name, args[0]) ? refusal({ hostname: args[0] }) : null;
    return err ? Promise.reject(err) : orig.apply(this, args);
  };
  for (const name of DNS_BY_NAME) {
    patch(dns, name, callbackStyle(name));
    patch(dns.Resolver.prototype, name, callbackStyle(name));
    patch(dns.promises, name, promiseStyle(name));
    patch(dns.promises.Resolver.prototype, name, promiseStyle(name));
  }

  // `import { lookup } from 'node:dns'` bindings follow the patched functions.
  syncBuiltinESMExports();
  return () => {
    for (const u of undo.reverse()) u();
    syncBuiltinESMExports();
  };
}
