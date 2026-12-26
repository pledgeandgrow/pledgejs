/**
 * ROADMAP-2 goal 184: the horizontal-scaling checklist, enforced. When an
 * app runs as more than one instance (`instances` in pledge.config, or
 * `PLEDGE_INSTANCES`), state that lives in one process's memory silently
 * breaks: a session created on instance A is unknown on B, a rate limit is
 * multiplied by the instance count, a replay or idempotency key consumed on
 * A can be replayed on B, and a job queued in memory dies with its process.
 * `pledge doctor` reports each such store as an error.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { middlewareFiles, type PledgeConfig } from 'pledgestack-shared';
import { rateLimitStorePolicy } from 'pledgestack-server';
import type { Diagnostic } from './doctor';

const CAT = 'Scaling';

/** Process-memory constructors from `pledgestack/kit` and friends, by the checklist area they break. */
const MEMORY_STORES: ReadonlyArray<{ re: RegExp; area: 'sessions' | 'rate limits' | 'caches' | 'jobs'; what: string; fix: string }> = [
  { re: /\bmemoryJobBackend\s*\(/, area: 'jobs', what: 'memoryJobBackend()', fix: 'createQueue({ backend: sqlJobBackend(db) })' },
  { re: /\bcreateQueue\s*\(\s*\)/, area: 'jobs', what: 'createQueue() without a backend (in-memory queue)', fix: 'createQueue({ backend: sqlJobBackend(db) })' },
  { re: /\bcreateQueue\s*\(\s*\{(?![^}]*\bbackend\b)[^}]*\}\s*\)/, area: 'jobs', what: 'createQueue({...}) without a backend (in-memory queue)', fix: 'pass backend: sqlJobBackend(db)' },
  { re: /\bmemoryScheduleStore\s*\(/, area: 'jobs', what: 'memoryScheduleStore() (each instance runs every schedule)', fix: 'sqlScheduleStore(db)' },
  { re: /\bmemoryRateLimitStore\s*\(/, area: 'rate limits', what: 'memoryRateLimitStore()', fix: 'redisRateLimitStore(...) or another shared store' },
  { re: /\bmemoryReplayStore\s*\(/, area: 'caches', what: 'memoryReplayStore() (a token used on one instance can be replayed on another)', fix: 'a ReplayStore on Redis or the database' },
  { re: /\bmemoryIdempotencyStore\s*\(/, area: 'caches', what: 'memoryIdempotencyStore() (webhooks can be processed once per instance)', fix: 'an IdempotencyStore on Redis or the database' },
  { re: /\bmemoryFlagStore\s*\(/, area: 'caches', what: 'memoryFlagStore() (flag changes reach one instance only)', fix: 'a FlagStore on the database' },
  { re: /\bmemoryNotificationStore\s*\(/, area: 'caches', what: 'memoryNotificationStore()', fix: 'a NotificationStore on the database' },
  { re: /\bmemoryChunkStore\s*\(/, area: 'caches', what: 'memoryChunkStore() (resumable uploads break when a chunk lands on another instance)', fix: 'a ChunkStore on shared storage' },
  { re: /\bmemoryStorage\s*\(/, area: 'caches', what: 'memoryStorage() (uploads)', fix: 'a shared upload driver (object storage or a shared volume)' },
  { re: /\bmemoryScimStore\s*\(/, area: 'caches', what: 'memoryScimStore()', fix: 'a ScimStore on the database' },
  { re: /\bmemoryWebhookEndpointStore\s*\(|\bmemoryDeliveryLog\s*\(/, area: 'jobs', what: 'in-memory outbound webhook store/log', fix: 'stores on the database' },
  { re: /\bnew\s+MemorySessionStore\s*\(|\bmemorySessionStore\s*\(/, area: 'sessions', what: 'an in-memory session store', fix: "session.store: 'redis' or a SecurityKeyValueStore" },
];

/** Instance count from config, overridden by `PLEDGE_INSTANCES`. */
export function configuredInstances(config: Pick<PledgeConfig, 'instances'>, env: Record<string, string | undefined> = process.env): number {
  const fromEnv = env.PLEDGE_INSTANCES !== undefined ? Number.parseInt(env.PLEDGE_INSTANCES, 10) : NaN;
  const n = Number.isFinite(fromEnv) ? fromEnv : config.instances ?? 1;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || !existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out, depth + 1);
    else if (/\.(tsx?|jsx?|mjs)$/.test(e.name) && !/\.(test|spec)\./.test(e.name) && statSync(p).size < 512 * 1024) out.push(p);
  }
  return out;
}

/** The app's own source files, tests left out. */
export function appSources(rootDir: string, appDir = 'app', middlewarePath?: string): string[] {
  const middleware = middlewareFiles({ appDir, middlewarePath }).map((name) => join(rootDir, name)).filter((file) => existsSync(file));
  return [...new Set([...middleware, ...[appDir, 'lib', 'src', 'server'].flatMap((dir) => walk(join(rootDir, dir)))])];
}

/** Comments mention names too; only code counts. */
export function withoutComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Process-memory stores used by the app's server code. */
export function findMemoryStores(rootDir: string, appDir = 'app', middlewarePath?: string): Array<{ file: string; area: string; what: string; fix: string }> {
  const found: Array<{ file: string; area: string; what: string; fix: string }> = [];
  for (const file of appSources(rootDir, appDir, middlewarePath)) {
    const text = withoutComments(readFileSync(file, 'utf8'));
    for (const s of MEMORY_STORES) {
      if (s.re.test(text)) found.push({ file: relative(rootDir, file).replaceAll('\\', '/'), area: s.area, what: s.what, fix: s.fix });
    }
  }
  return found;
}

export function checkHorizontalScaling(
  config: Pick<PledgeConfig, 'instances' | 'session' | 'rateLimit' | 'security' | 'rootDir' | 'appDir' | 'middlewarePath'>,
  diags: Diagnostic[],
  opts: { env?: Record<string, string | undefined> } = {},
): void {
  const env = opts.env ?? process.env;
  const instances = configuredInstances(config, env);
  if (instances <= 1) {
    diags.push({ level: 'info', category: CAT, message: 'Single instance (set `instances` or PLEDGE_INSTANCES to check multi-instance readiness)' });
    return;
  }
  const before = diags.length;
  const fail = (message: string, fix: string): void => { diags.push({ level: 'error', category: CAT, message: `instances: ${instances} — ${message}`, fix }); };

  // Sessions.
  const s = config.session;
  if (s && s.store === 'memory') {
    fail("sessions use the 'memory' store: a session created on one instance is unknown on the others", "Set session.store to 'redis' or a shared SecurityKeyValueStore");
  } else if (s && s.store === undefined) {
    diags.push({
      level: 'warning', category: CAT,
      message: `instances: ${instances} — sessions are stateless signed cookies: they work on every instance but cannot be revoked`,
      fix: "Set session.store to 'redis' or a shared SecurityKeyValueStore",
    });
  }

  // Rate limits.
  if (config.rateLimit !== false) {
    const policy = rateLimitStorePolicy(config, {});
    if (policy.level !== 'ok') {
      fail(`rate limits use the per-process memory store: the effective limit is ${instances}× the configured one`, 'Set rateLimit.store to a store shared by every instance: sqlRateLimitStore on the app\'s own Postgres or SQLite, or redisRateLimitStore');
    }
  }

  // Caches and jobs (and any other process-memory store) in app code.
  for (const f of findMemoryStores(config.rootDir, config.appDir || 'app', config.middlewarePath)) {
    fail(`${f.area} use process memory: ${f.what} in ${f.file}`, `Use ${f.fix}`);
  }

  if (diags.length === before) {
    diags.push({ level: 'ok', category: CAT, message: `instances: ${instances} — sessions, rate limits, caches and jobs use shared stores` });
  }
}
