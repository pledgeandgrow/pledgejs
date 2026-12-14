import { sql } from '@pledgestack/kit';
import { verifyStoredChain } from './audit';
import { databaseCheck } from './db';
import type { Ops } from './ops';

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/** Readiness: the database answers and is migrated. Cheap; polled by load balancers. */
export async function readiness(ops: Ops): Promise<Check[]> {
  const db = await databaseCheck(ops.db);
  const [m] = await ops.db.query<{ n: number }>(sql`SELECT COUNT(*) AS n FROM pledge_migrations`);
  return [
    { name: 'database', ok: db.ok, detail: db.detail },
    { name: 'migrations', ok: Number(m?.n ?? 0) >= 2, detail: `${m?.n ?? 0} applied` },
  ];
}

/** The operations page: readiness plus the audit chain, retention, sessions and process facts. */
export async function fullStatus(ops: Ops): Promise<{ checks: Check[]; facts: Array<[string, string]> }> {
  const checks = await readiness(ops);
  const chain = await verifyStoredChain(ops.db);
  checks.push({ name: 'audit chain', ok: chain.ok, detail: chain.ok ? `${chain.count} events verified` : `broken at #${chain.brokenAt}: ${chain.reason}` });
  checks.push({
    name: 'retention',
    ok: ops.lastRetention?.ok ?? false,
    detail: ops.lastRetention ? `${ops.lastRetention.at} — ${ops.lastRetention.detail}` : 'not run yet',
  });
  const mem = process.memoryUsage();
  const facts: Array<[string, string]> = [
    ['Uptime', `${Math.round((Date.now() - ops.startedAt) / 1000)} s`],
    ['Active sessions', String(await ops.kv.count('pledge:session:'))],
    ['Active PII reveal grants', String(await ops.kv.count('reveal:'))],
    ['Heap used', `${(mem.heapUsed / 1048576).toFixed(1)} MB`],
    ['RSS', `${(mem.rss / 1048576).toFixed(1)} MB`],
    ['Node', process.version],
    ['Tracing', ops.config.otlpEndpoint ? `OTLP → ${new URL(ops.config.otlpEndpoint).host}` : 'off (set OTEL_EXPORTER_OTLP_ENDPOINT)'],
  ];
  return { checks, facts };
}
