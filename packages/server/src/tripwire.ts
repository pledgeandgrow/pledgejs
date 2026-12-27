/**
 * Tripwires: decoy paths and a decoy form field (docs/security.md).
 *
 * Nothing in the app links to a decoy, so a request for one comes from a
 * scanner, never from a visitor. The hit is recorded and the request goes on
 * like any other: the prober gets the app's usual not-found page and learns
 * nothing. With `block`, the client then gets the not-found page for every
 * request for that many seconds.
 */
import type { PledgeConfig, TripwireConfig, TripwireEvent } from 'pledgestack-shared';

/** Paths scanners try on every site. None of them is a PledgeStack route. */
export const DEFAULT_DECOY_PATHS = [
  '/wp-admin', '/wp-login.php', '/xmlrpc.php', '/wp-content/plugins',
  '/phpmyadmin', '/pma', '/admin.php', '/administrator', '/phpinfo.php', '/server-status',
  '/.env', '/.env.local', '/.env.production', '/.git/config', '/.git/HEAD', '/.svn/entries', '/.DS_Store',
  '/.aws/credentials', '/.ssh/id_rsa', '/config.php', '/web.config', '/backup.sql', '/dump.sql', '/db.sql',
  '/actuator/env', '/actuator/heapdump', '/console', '/vendor/phpunit', '/cgi-bin/', '/boaform/admin',
];

const MAX_BLOCKED = 10_000;

export interface Tripwires {
  /** A decoy path (exact, or below a decoy folder), unless the app has a route for it. */
  isDecoy(pathname: string, hasRoute: boolean): boolean;
  isBlocked(clientId: string): boolean;
  formField: boolean;
  trip(event: Omit<TripwireEvent, 'at'>, rawClientId: string): void;
}

export function resolveTripwires(config: Pick<PledgeConfig, 'tripwires'>, log: (e: TripwireEvent) => void = defaultLog): Tripwires | null {
  if (!config.tripwires) return null;
  const t: TripwireConfig = config.tripwires === true ? {} : config.tripwires;
  const paths = [...(t.defaults === false ? [] : DEFAULT_DECOY_PATHS), ...(t.paths ?? [])].map((p) => p.toLowerCase().replace(/\/+$/, '') || '/');
  const exact = new Set(paths);
  const blockMs = Math.max(0, (t.block ?? 0) * 1000);
  const blocked = new Map<string, number>();
  return {
    formField: t.formField !== false,
    isDecoy(pathname, hasRoute) {
      if (hasRoute) return false;
      let p: string;
      try {
        p = decodeURIComponent(pathname).toLowerCase().replace(/\/+$/, '') || '/';
      } catch {
        p = pathname.toLowerCase();
      }
      if (exact.has(p)) return true;
      return paths.some((d) => d !== '/' && p.startsWith(`${d}/`));
    },
    isBlocked(clientId) {
      const until = blocked.get(clientId);
      if (until === undefined) return false;
      if (until > Date.now()) return true;
      blocked.delete(clientId);
      return false;
    },
    trip(event, rawClientId) {
      if (blockMs) {
        if (blocked.size >= MAX_BLOCKED) blocked.delete(blocked.keys().next().value as string);
        blocked.set(rawClientId, Date.now() + blockMs);
      }
      const full: TripwireEvent = { ...event, at: new Date().toISOString() };
      try {
        (t.onTrip ?? log)(full);
      } catch {
        // A sink must never break the request it observes.
      }
    },
  };
}

function defaultLog(e: TripwireEvent): void {
  console.warn(`[pledgestack] tripwire: ${e.kind === 'path' ? `decoy path ${e.method} ${e.path}` : `decoy form field filled on ${e.path}`} from ${e.clientIdentifier}`);
}
