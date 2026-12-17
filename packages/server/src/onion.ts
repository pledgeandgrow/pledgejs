/**
 * Onion mode: serving the app as a Tor onion service (docs/onion.md).
 *
 * Tor connects to the app from 127.0.0.1, so on an onion service every
 * visitor has the same IP address: an IP-keyed rate limit is either useless
 * or, worse, lets one client exhaust everyone's budget. With
 * `HiddenServiceExportCircuitID haproxy` Tor prefixes each connection with a
 * PROXY protocol v1 line whose source address encodes the Tor circuit:
 *
 *   PROXY TCP6 fc00:dead:beef:4dad::ab:cd ::1 65535 80\r\n
 *
 * The onion listener reads that line before HTTP parsing and gives the
 * request the peer `onion:<circuit>`; `onionClientIdentifier` then keys rate
 * limits and lockouts per circuit. A client can open new circuits, but each
 * costs it a rendezvous (and proof-of-work under load, see `onionTorrc`);
 * a cookie, by contrast, costs nothing to forge, so sessions are never used
 * as the key.
 */
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import type { Server } from 'node:http';
import type { OnionConfig, PledgeConfig } from 'pledgestack-shared';

/** Peer addresses of requests that came through the onion listener start with this. */
export const ONION_PEER_PREFIX = 'onion:';
const CIRCUIT = Symbol('pledge.onionCircuit');
/** Tor's prefix for exported circuit IDs (fc00:dead:beef:4dad::/64). */
const TOR_CIRCUIT_PREFIX = /^fc00:dead:beef:4dad:/i;
const MAX_PROXY_LINE = 108; // PROXY protocol v1 maximum, CRLF included
const PROXY_TIMEOUT_MS = 5000;

export type ProxyHeader = { circuit: string; rest: Buffer } | 'incomplete' | 'invalid';

/**
 * Parses Tor's PROXY v1 line at the start of `buf`. `circuit` is the
 * source address (the circuit ID, in Tor's fc00:dead:beef:4dad::/64).
 */
export function parseTorProxyHeader(buf: Buffer): ProxyHeader {
  const end = buf.indexOf('\r\n');
  if (end < 0) return buf.length >= MAX_PROXY_LINE ? 'invalid' : 'incomplete';
  if (end + 2 > MAX_PROXY_LINE) return 'invalid';
  const m = /^PROXY TCP6 ([0-9a-f:]+) ([0-9a-f:]+) (\d{1,5}) (\d{1,5})$/i.exec(buf.subarray(0, end).toString('latin1'));
  if (!m || !TOR_CIRCUIT_PREFIX.test(m[1])) return 'invalid';
  return { circuit: m[1].toLowerCase().replace(TOR_CIRCUIT_PREFIX, ''), rest: buf.subarray(end + 2) };
}

/** The peer string the handler sees for a socket accepted by the onion listener. */
export function onionPeer(socket: Socket): string {
  const circuit = (socket as Socket & { [CIRCUIT]?: string })[CIRCUIT];
  return `${ONION_PEER_PREFIX}${circuit ?? ''}`;
}

/** Rate-limit / lockout key for an onion peer: the circuit, or one shared bucket without circuit IDs. */
export function onionClientIdentifier(peer: string): string {
  const circuit = peer.slice(ONION_PEER_PREFIX.length);
  return circuit ? `onion-circuit:${circuit}` : 'onion-anonymous';
}

export interface OnionListenOptions {
  listen: number | string;
  circuitIds: boolean;
}

/**
 * Accepts Tor's connections on 127.0.0.1:<port> or a unix socket and hands
 * them to `http` (which must not listen itself). With `circuitIds`, a
 * connection must start with Tor's PROXY line within 5 seconds or it is
 * closed: anything else reaching this port is not Tor. Closing `http` also
 * closes the listener.
 */
export function listenOnion(http: Server, options: OnionListenOptions, onListening?: () => void): NetServer {
  const net = createNetServer((socket) => {
    if (!options.circuitIds) {
      http.emit('connection', socket);
      return;
    }
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(), PROXY_TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = parseTorProxyHeader(buf);
      if (parsed === 'incomplete') return;
      clearTimeout(timer);
      socket.off('data', onData);
      if (parsed === 'invalid') {
        socket.destroy();
        return;
      }
      socket.pause();
      (socket as Socket & { [CIRCUIT]?: string })[CIRCUIT] = parsed.circuit;
      if (parsed.rest.length) socket.unshift(parsed.rest);
      http.emit('connection', socket);
      socket.resume();
    };
    socket.on('data', onData);
    socket.on('error', () => clearTimeout(timer));
    socket.on('close', () => clearTimeout(timer));
  });
  if (typeof options.listen === 'number') net.listen(options.listen, '127.0.0.1', onListening);
  else net.listen(options.listen, onListening);
  const close = http.close.bind(http);
  http.close = ((cb?: (err?: Error) => void) => {
    net.close();
    return close(cb);
  }) as Server['close'];
  return net;
}

/**
 * Response headers an onion service should not send: they identify the
 * software, correlate requests, or (Date) expose the server's clock skew,
 * a known way to link an onion service to its clearnet host.
 */
const IDENTIFYING_HEADER = /^(server|x-powered-by|x-request-id|x-runtime|x-generator|x-pledge[\w-]*|x-pledgestack[\w-]*|via|date)$/i;

/** Mutates `headers`: on top of `stripIdentifyingHeaders` (every response), what an onion service also drops. */
export function stripOnionHeaders<T extends Record<string, unknown>>(headers: T): T {
  for (const k of Object.keys(headers)) if (IDENTIFYING_HEADER.test(k)) delete headers[k];
  return headers;
}

/** Whether the app is served only as an onion service (`siteUrl` is its onion address). */
export function isOnionOnly(config: Pick<PledgeConfig, 'onion' | 'siteUrl'>): boolean {
  if (!config.onion || !config.siteUrl) return false;
  try {
    return new URL(config.siteUrl).origin === new URL(config.onion.address).origin;
  } catch {
    return false;
  }
}

export interface TorrcOptions {
  /** HiddenServiceDir (Tor keeps the service's keys there). */
  hiddenServiceDir?: string;
  /** Virtual port visitors use (default 80). */
  virtualPort?: number;
}

/**
 * The torrc block for the app's onion service: where Tor forwards, circuit
 * IDs for per-circuit limits, and Tor's own DoS defenses (introduction rate
 * limits and, under load, client proof-of-work, Tor ≥ 0.4.8).
 */
export function onionTorrc(onion: OnionConfig, config: Pick<PledgeConfig, 'rateLimit'> = {}, options: TorrcOptions = {}): string {
  const listen = onion.listen ?? 3080;
  const target = typeof listen === 'number' ? `127.0.0.1:${listen}` : `unix:${listen}`;
  const rl = typeof config.rateLimit === 'object' ? config.rateLimit : {};
  // Tor's queue rate is per second of introductions; derive a ceiling from the app's sustained rate.
  const pow = onion.pow === false ? null : { queueRate: onion.pow?.queueRate ?? Math.max(50, Math.round((rl.refillRate ?? 10) * 25)), queueBurst: onion.pow?.queueBurst ?? Math.max(500, (rl.maxTokens ?? 100) * 25) };
  const lines = [
    '# Generated by `pledge onion torrc`. Append to your torrc and reload Tor.',
    `HiddenServiceDir ${options.hiddenServiceDir ?? '/var/lib/tor/pledge-app/'}`,
    `HiddenServicePort ${options.virtualPort ?? 80} ${target}`,
    '# Each connection starts with a PROXY line carrying its circuit ID: rate limits are kept per circuit.',
    `HiddenServiceExportCircuitID ${onion.circuitIds === false ? 'none' : 'haproxy'}`,
    '# Close a circuit that opens too many streams.',
    'HiddenServiceMaxStreams 64',
    'HiddenServiceMaxStreamsCloseCircuit 1',
    '# Rate-limit introductions at the introduction points.',
    'HiddenServiceEnableIntroDoSDefense 1',
    'HiddenServiceEnableIntroDoSRatePerSec 25',
    'HiddenServiceEnableIntroDoSBurstPerSec 200',
  ];
  if (pow) {
    lines.push(
      '# Under load, clients solve a proof-of-work puzzle before connecting (Tor >= 0.4.8).',
      'HiddenServicePoWDefensesEnabled 1',
      `HiddenServicePoWQueueRate ${pow.queueRate}`,
      `HiddenServicePoWQueueBurst ${pow.queueBurst}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** CSP source expressions that name no host, so they cannot reach the clearnet. */
const HOSTLESS_SOURCE = /^('[^']*'|data:|blob:|mediastream:|filesystem:|\*?\/.*)$/i;

/**
 * Drops every host source that is not an onion host from the response's CSP
 * (`Content-Security-Policy` and its report-only twin): an onion page then
 * cannot load fonts, scripts, images or anything else from the clearnet,
 * whatever the app's CSP config adds. A bare `*` or scheme source (`https:`)
 * is replaced by `'self'`.
 */
export function restrictCspToOnion<T extends Record<string, unknown>>(headers: T): T {
  for (const k of Object.keys(headers)) {
    if (!/^content-security-policy(-report-only)?$/i.test(k) || typeof headers[k] !== 'string') continue;
    const directives = (headers[k] as string).split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
      const [name, ...sources] = d.split(/\s+/);
      if (/^(report-uri|report-to|sandbox|upgrade-insecure-requests|block-all-mixed-content|require-trusted-types-for|trusted-types)$/i.test(name)) return d;
      const kept = sources.filter((src) => HOSTLESS_SOURCE.test(src) || onionSource(src));
      const dropped = kept.length < sources.length;
      if (!kept.length) return `${name} ${dropped ? "'self'" : "'none'"}`;
      if (dropped && !kept.some((x) => x !== "'none'")) return `${name} 'self'`;
      return `${name} ${kept.join(' ')}`;
    });
    (headers as Record<string, unknown>)[k] = directives.join('; ');
  }
  return headers;
}

function onionSource(src: string): boolean {
  const host = src.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/:]/)[0];
  return /^(\*\.)?[a-z2-7]{56}\.onion$/i.test(host);
}
