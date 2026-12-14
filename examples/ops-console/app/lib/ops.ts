import { defineAuth, type ResolvedAuth } from 'pledgestack/auth';
import { flushTraces, initTracing, onShutdown } from 'pledgestack/server';
import type { AuditLog, Database, FieldKeyring } from '@pledgestack/kit';
import { openAuditLog, pruneAudit } from './audit';
import { applyRetention } from './customers';
import { databasePath, migrate, openDatabase } from './db';
import { createFlags, type OpsFlags } from './flags';
import { sqliteKvStore, type KvStore } from './kv-store';
import { loadConfig, type OpsConfig } from './config';
import { seedDemo } from './seed';

/**
 * Process-wide services, created once on first use and kept on globalThis:
 * route bundles are separate modules, and this must be one database handle
 * and one audit chain per process.
 */
export interface Ops {
  config: OpsConfig;
  db: Database;
  kv: KvStore;
  audit: AuditLog;
  auth: ResolvedAuth;
  keyring: FieldKeyring;
  flags: OpsFlags;
  startedAt: number;
  lastRetention?: { at: string; ok: boolean; detail: string };
}

const KEY = Symbol.for('ops-console.services');
const g = globalThis as unknown as Record<symbol, Promise<Ops> | undefined>;

/** Session lifetime: a working day. Step-up grants last 5 minutes (StepUpPolicy default). */
export const SESSION_TTL_S = 8 * 3600;

export function getOps(): Promise<Ops> {
  g[KEY] ??= boot().catch((e) => {
    // Let the next request retry rather than caching a failed boot forever.
    g[KEY] = undefined;
    throw e;
  });
  return g[KEY]!;
}

async function boot(): Promise<Ops> {
  const config = loadConfig();
  const db = await openDatabase(databasePath());
  await migrate(db);
  const kv = sqliteKvStore(db);
  if (config.seed === 'demo') {
    await seedDemo(db, config.keyring, {
      password: requireEnv('OPS_DEMO_PASSWORD'),
      totpSeed: requireEnv('OPS_DEMO_TOTP_SEED'),
    });
  }
  const auth = await defineAuth({
    appName: 'Ops Console',
    providers: ['password'],
    session: {
      secret: config.sessionSecret.reveal(),
      store: kv,
      ttl: SESSION_TTL_S,
      // The payload carries role and step-up state: keep it unreadable too.
      encrypt: true,
      cookie: { sameSite: 'strict' },
    },
    mfa: { issuer: 'Ops Console', store: kv },
    lockout: { store: kv, maxAttempts: 5, baseLockoutSeconds: 60 },
  });
  const ops: Ops = {
    config,
    db,
    kv,
    audit: await openAuditLog(db),
    auth,
    keyring: config.keyring,
    flags: createFlags(db),
    startedAt: Date.now(),
  };
  startBackgroundWork(ops);
  return ops;
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required when OPS_SEED=demo`);
  return v;
}

/** Retention, tracing and shutdown: timers are unref'd so they never hold the process open. */
function startBackgroundWork(ops: Ops): void {
  const runRetention = async () => {
    try {
      const results = await applyRetention(ops.db);
      const pruned = await pruneAudit(ops.db, ops.config.auditKeepDays * 86_400_000);
      await ops.kv.sweep();
      ops.lastRetention = { at: new Date().toISOString(), ok: true, detail: `${results.map((r) => `${r.table}: ${r.rows}`).join(', ')}, audit: ${pruned}` };
    } catch (e) {
      ops.lastRetention = { at: new Date().toISOString(), ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  };
  void runRetention();
  const retention = setInterval(runRetention, ops.config.retentionEveryMs);
  retention.unref();

  let traces: NodeJS.Timeout | undefined;
  if (ops.config.otlpEndpoint) {
    initTracing({ enabled: true, serviceName: ops.config.serviceName, exporter: 'otlp', endpoint: ops.config.otlpEndpoint });
    traces = setInterval(() => void flushTraces(), 5000);
    traces.unref();
  }

  // Runs after in-flight requests have finished (SIGTERM → drain → hooks).
  onShutdown(async () => {
    clearInterval(retention);
    if (traces) clearInterval(traces);
    if (ops.config.otlpEndpoint) await flushTraces();
    await ops.db.close();
  });
}
