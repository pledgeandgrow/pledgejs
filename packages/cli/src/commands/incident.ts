/**
 * Incident tooling (ROADMAP-2 goal 190).
 *
 *   pledge sessions revoke --all        every session, on every instance
 *   pledge sessions revoke --user <id>  one user's sessions
 *   pledge maintenance on|off|status    503 page on every instance
 *   pledge auth rotate-secret [--revoke-all]  (commands/auth.ts)
 *
 * Session revocation writes to the app's shared session store
 * (`session.store` in pledge.config). Stateless cookie sessions cannot be
 * revoked one by one: rotate the secret without keeping the old one instead.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { resolveSessionStore, revokeAllSessions, SessionManager, type SessionStoreConfig } from 'pledgestack-auth';
import { maintenanceFilePath, readMaintenanceFile } from 'pledgestack-server';

export class IncidentCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncidentCommandError';
  }
}

export interface SessionsRevokeOptions {
  all?: boolean;
  user?: string;
  /** Output sink (default console.log). */
  log?: (line: string) => void;
  now?: number;
}

export async function sessionsCommand(config: Pick<PledgeConfig, 'session'>, sub: string | undefined, opts: SessionsRevokeOptions = {}): Promise<void> {
  const log = opts.log ?? ((l: string) => console.log(l));
  if (sub !== 'revoke' || (!opts.all && !opts.user) || (opts.all && opts.user)) {
    throw new IncidentCommandError('usage: pledge sessions revoke --all | --user <id>');
  }
  const s = config.session;
  if (!s) throw new IncidentCommandError('no `session` block in pledge.config — this app has no framework sessions to revoke');
  if (s.store === undefined) {
    throw new IncidentCommandError(
      'sessions are stateless signed cookies and cannot be revoked one by one — run `pledge auth rotate-secret --revoke-all` and redeploy without the old secret',
    );
  }
  if (s.store === 'memory') {
    throw new IncidentCommandError("sessions use the 'memory' store, which lives inside the server process — restart the server to drop every session");
  }
  const store = await resolveSessionStore(s.store as SessionStoreConfig);
  const ttl = typeof s.ttl === 'number' ? s.ttl : 7 * 24 * 60 * 60;
  if (opts.all) {
    const epoch = await revokeAllSessions(store, ttl, opts.now);
    log(`Revoked every session issued at or before ${new Date(epoch).toISOString()} (all instances sharing the store).`);
    return;
  }
  // The secret is not needed to delete records; SessionManager wants one.
  const manager = new SessionManager({ secret: 'x'.repeat(32), store, ttl });
  await manager.revokeAllForUser(opts.user!);
  log(`Revoked every session of user ${JSON.stringify(opts.user)}.`);
}

export interface MaintenanceOptions {
  message?: string;
  retryAfter?: number;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  now?: () => Date;
}

export function maintenanceCommand(config: Pick<PledgeConfig, 'rootDir'>, sub: string | undefined, opts: MaintenanceOptions = {}): void {
  const log = opts.log ?? ((l: string) => console.log(l));
  const path = maintenanceFilePath(config.rootDir, opts.env ?? process.env);
  if (sub === 'on') {
    const state = {
      since: (opts.now ?? (() => new Date()))().toISOString(),
      ...(opts.message ? { message: opts.message.slice(0, 500) } : {}),
      ...(opts.retryAfter && opts.retryAfter > 0 ? { retryAfter: Math.floor(opts.retryAfter) } : {}),
    };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(state, null, 2) + '\n');
    log(`Maintenance mode ON (${path}). Every instance reading this file answers 503 within a second; /health and /ready keep answering.`);
  } else if (sub === 'off') {
    rmSync(path, { force: true });
    log(`Maintenance mode OFF (${path} removed).`);
  } else if (sub === 'status' || sub === undefined) {
    const state = readMaintenanceFile(path);
    log(state ? `Maintenance mode is ON since ${state.since ?? 'unknown'}${state.message ? `: ${state.message}` : ''}` : 'Maintenance mode is OFF');
  } else {
    throw new IncidentCommandError('usage: pledge maintenance on [--message <text>] | off | status');
  }
}
