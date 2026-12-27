/**
 * Writes runtime access evidence (see pledgestack-shared access-evidence):
 * per route file and method, which checks ran, how often each passed or
 * failed, and the response statuses. On in `pledge dev` and wherever
 * `PLEDGE_ACCESS_EVIDENCE=1` is set (a test run). `pledge report access`
 * merges it into the inventory. Writes are batched, at most once a second.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { AccessCheck } from 'pledgestack-shared';

export const ACCESS_EVIDENCE_FILE = '.pledge/access-evidence.json';

export interface MethodEvidence {
  requests: number;
  statuses: Record<string, number>;
  /** `session`, `permission:orders.read`, … → counts. */
  checks: Record<string, { passed: number; failed: number }>;
  lastSeen: string;
}

export interface AccessEvidence {
  schema: 'pledge-access-evidence/v1';
  routes: Record<string, Record<string, MethodEvidence>>;
}

export function readAccessEvidence(rootDir: string): AccessEvidence {
  try {
    const doc = JSON.parse(readFileSync(join(rootDir, ACCESS_EVIDENCE_FILE), 'utf8')) as AccessEvidence;
    if (doc?.schema === 'pledge-access-evidence/v1' && doc.routes && typeof doc.routes === 'object') return doc;
  } catch {
    /* none yet */
  }
  return { schema: 'pledge-access-evidence/v1', routes: {} };
}

/** Adds one request's checks (pure). */
export function addEvidence(doc: AccessEvidence, file: string, method: string, status: number, checks: readonly AccessCheck[], now = new Date()): void {
  const route = (doc.routes[file] ??= {});
  const m = (route[method] ??= { requests: 0, statuses: {}, checks: {}, lastSeen: '' });
  m.requests++;
  m.statuses[String(status)] = (m.statuses[String(status)] ?? 0) + 1;
  m.lastSeen = now.toISOString();
  for (const c of checks) {
    const key = c.detail ? `${c.kind}:${c.detail}` : c.kind;
    const e = (m.checks[key] ??= { passed: 0, failed: 0 });
    if (c.passed) e.passed++;
    else e.failed++;
  }
}

export function accessEvidenceEnabled(isDev: boolean, env: Record<string, string | undefined> = process.env): boolean {
  if (env.PLEDGE_ACCESS_EVIDENCE === '0') return false;
  return isDev || env.PLEDGE_ACCESS_EVIDENCE === '1';
}

/** A recorder for one server: `record()` per request, flushed to disk shortly after. */
export function createAccessEvidenceRecorder(rootDir: string): { record(routeFile: string, method: string, status: number, checks: readonly AccessCheck[]): void; flush(): void } {
  const doc = readAccessEvidence(rootDir);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      mkdirSync(join(rootDir, '.pledge'), { recursive: true });
      const path = join(rootDir, ACCESS_EVIDENCE_FILE);
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
      renameSync(tmp, path);
    } catch {
      /* evidence is best effort */
    }
  };
  return {
    record(routeFile, method, status, checks) {
      const rel = relative(rootDir, routeFile).split('\\').join('/');
      if (rel.startsWith('..')) return;
      addEvidence(doc, rel, method.toUpperCase(), status, checks);
      timer ??= setTimeout(flush, 1000);
      timer.unref?.();
    },
    flush,
  };
}
