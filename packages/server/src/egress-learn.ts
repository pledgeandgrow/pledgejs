/**
 * Egress learning mode (`pledge dev`). The allowlist interceptor watches every
 * outbound connection without blocking it, and records the hosts the app
 * reaches that `egress.allow` (and route `net:<host>` grants) do not cover,
 * with the route that reached each one, in `.pledge/egress-learned.json`.
 * `pledge egress` turns that into a proposed change to `pledge.egress.json`
 * for review, instead of a production failure followed by hand edits.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installEgressAllowlist, installRouteEgressScopes } from './runtime-security';

export const EGRESS_LEARNED_FILE = '.pledge/egress-learned.json';

export interface LearnedHost {
  /** `host` or `host:port` (the port when not 80/443). */
  host: string;
  /** Routes that reached it (project-relative files); empty when outside a request. */
  routes: string[];
  firstSeen: string;
  lastSeen: string;
  count: number;
}

export interface EgressLearned {
  schema: 'pledge-egress-learned/v1';
  hosts: LearnedHost[];
}

const LOOPBACK = /^(?:localhost|.*\.localhost|127(?:\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0)$/i;

export function readEgressLearned(rootDir: string): EgressLearned {
  try {
    const doc = JSON.parse(readFileSync(join(rootDir, EGRESS_LEARNED_FILE), 'utf8')) as EgressLearned;
    if (doc?.schema === 'pledge-egress-learned/v1' && Array.isArray(doc.hosts)) return doc;
  } catch {
    /* none yet */
  }
  return { schema: 'pledge-egress-learned/v1', hosts: [] };
}

export function writeEgressLearned(rootDir: string, doc: EgressLearned): void {
  const path = join(rootDir, EGRESS_LEARNED_FILE);
  mkdirSync(join(rootDir, '.pledge'), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...doc, hosts: [...doc.hosts].sort((a, b) => a.host.localeCompare(b.host)) }, null, 2)}\n`);
  renameSync(tmp, path);
}

/** Adds one observation to a learned document (pure; for tests and the recorder). */
export function recordLearned(doc: EgressLearned, host: string, port: string | undefined, route: string | undefined, now = new Date()): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (LOOPBACK.test(h)) return false;
  const key = port && port !== '80' && port !== '443' ? `${h}:${port}` : h;
  const at = now.toISOString();
  let entry = doc.hosts.find((e) => e.host === key);
  const isNew = !entry;
  if (!entry) {
    entry = { host: key, routes: [], firstSeen: at, lastSeen: at, count: 0 };
    doc.hosts.push(entry);
  }
  entry.count++;
  entry.lastSeen = at;
  if (route && !entry.routes.includes(route)) {
    entry.routes.push(route);
    entry.routes.sort();
    return true;
  }
  return isNew;
}

/**
 * Installs learning mode for `pledge dev`. `allow` is what the config already
 * grants. Writes are batched (at most one per second). Returns an uninstaller.
 */
export function installEgressLearning(opts: { rootDir: string; allow: readonly string[]; log?: (line: string) => void }): () => void {
  const doc = readEgressLearned(opts.rootDir);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    try {
      writeEgressLearned(opts.rootDir, doc);
    } catch {
      /* best effort in dev */
    }
  };
  const restoreScopes = installRouteEgressScopes({ routes: [], rootDir: opts.rootDir, base: [...opts.allow] });
  const restore = installEgressAllowlist({
    allow: opts.allow,
    learn(host, port, route) {
      const known = doc.hosts.some((e) => e.host === host.toLowerCase());
      if (recordLearned(doc, host, port, route)) {
        if (!known && !LOOPBACK.test(host)) opts.log?.(`  ⓘ egress: ${host}${route ? ` (from ${route})` : ''} is not in egress.allow; run \`pledge egress\` to review`);
      }
      timer ??= setTimeout(flush, 1000);
      timer.unref?.();
    },
  });
  return () => {
    if (timer) {
      clearTimeout(timer);
      flush();
    }
    restore();
    restoreScopes();
  };
}

/** Hosts in `pledge.egress.json`, merged into `egress.allow` by the config loader. */
export const EGRESS_ALLOW_FILE = 'pledge.egress.json';

export function readEgressAllowFile(rootDir: string): string[] {
  const path = join(rootDir, EGRESS_ALLOW_FILE);
  if (!existsSync(path)) return [];
  const doc = JSON.parse(readFileSync(path, 'utf8')) as { allow?: unknown };
  if (!Array.isArray(doc.allow) || !doc.allow.every((h) => typeof h === 'string' && /^[a-z0-9.*-]+(?::\d{1,5})?$/i.test(h))) {
    throw new Error(`${EGRESS_ALLOW_FILE}: "allow" must be a list of host names (host or host:port)`);
  }
  return doc.allow as string[];
}
