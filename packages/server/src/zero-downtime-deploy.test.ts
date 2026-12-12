/**
 * ROADMAP-2 goal 186: zero-downtime deploy, side by side. Version 1 serves
 * traffic through a load balancer; the expand migration for version 2 runs
 * while v1 is live; v2 starts and both versions serve the same database at
 * once; v1 then drains (readiness 503 → the balancer stops routing → its
 * in-flight requests finish) and exits. A client hammering the balancer the
 * whole time sees no failed request, and rows written by v1 during the
 * overlap are read correctly by v2. Guide: docs/deploy/zero-downtime.md.
 */
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { checkMigrationSafety, openSqlite, runMigrations, sql, type Database, type Migration } from '@pledgestack/kit';
import { shutdownNodeServer, startNodeServer } from './node';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const M1: Migration = { id: '0001_orders', sql: 'CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, total INTEGER NOT NULL);' };
// v2's expand step: additive, with a default, so v1's INSERTs keep working.
const M2: Migration = { id: '0002_order_status', sql: "ALTER TABLE orders ADD COLUMN status TEXT NOT NULL DEFAULT 'open';" };

type Handler = (req: Request) => Promise<Response>;
const handlers = globalThis as unknown as Record<string, Handler>;

function makeApp(version: string): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), `pledge-deploy-${version}-`));
  dirs.push(root);
  const route = `export async function GET(req) { return globalThis.__deploy_${version}(req); }\nexport async function POST(req) { return globalThis.__deploy_${version}(req); }\n`;
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const base of [join(root, 'app', 'orders'), join(root, '.pledge', 'server', 'orders')]) mkdirSync(base, { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'orders', 'route.ts'), route);
  writeFileSync(join(root, '.pledge', 'server', 'orders', 'route.js'), route);
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    if (server.listening) resolve((server.address() as AddressInfo).port);
    else server.on('listening', () => resolve((server.address() as AddressInfo).port));
  });
}

function call(port: number, method: string, path: string, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, path, method, agent: false, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

/**
 * A minimal load balancer: round-robin over backends whose `/ready` answers
 * 200 (probed every 25 ms), retrying another backend when a connection is
 * refused — what nginx, HAProxy or a cloud balancer do.
 */
function loadBalancer() {
  const backends = new Map<number, { ready: boolean }>();
  let rr = 0;
  const probe = setInterval(() => {
    for (const [port, b] of backends) {
      call(port, 'GET', '/ready').then((r) => { b.ready = r.status === 200; }, () => { b.ready = false; });
    }
  }, 25);
  const forward = (port: number, req: IncomingMessage, body: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, path: req.url, method: req.method, agent: false, headers: { 'content-type': req.headers['content-type'] ?? 'text/plain' } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    r.on('error', reject);
    r.end(body || undefined);
  });
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => { body += c; });
    req.on('end', async () => {
      const ready = [...backends].filter(([, b]) => b.ready).map(([p]) => p);
      for (let attempt = 0; attempt < ready.length; attempt++) {
        const port = ready[(rr++) % ready.length];
        try {
          const out = await forward(port, req, body);
          res.writeHead(out.status, { 'content-type': 'application/json' });
          res.end(out.body);
          return;
        } catch {
          // connection refused/reset: try the next backend
        }
      }
      res.writeHead(502);
      res.end('no backend');
    });
  });
  server.listen(0, '127.0.0.1');
  return {
    server,
    add(port: number) { backends.set(port, { ready: false }); },
    remove(port: number) { backends.delete(port); },
    readyPorts: () => [...backends].filter(([, b]) => b.ready).map(([p]) => p),
    close: () => { clearInterval(probe); return new Promise<void>((r) => server.close(() => r())); },
  };
}

function appHandler(version: 1 | 2, db: Database): Handler {
  return async (req) => {
    if (req.method === 'POST') {
      const { total } = (await req.json()) as { total: number };
      // v1 knows nothing about `status`; the column's default covers it.
      if (version === 1) await db.execute(sql`INSERT INTO orders (total) VALUES (${total})`);
      else await db.execute(sql`INSERT INTO orders (total, status) VALUES (${total}, ${'paid'})`);
      return Response.json({ version, ok: true }, { status: 201 });
    }
    const rows = version === 1
      ? await db.query<{ total: number }>(sql`SELECT total FROM orders ORDER BY id`)
      : await db.query<{ total: number; status: string }>(sql`SELECT total, status FROM orders ORDER BY id`);
    return Response.json({ version, count: rows.length, statuses: version === 2 ? [...new Set(rows.map((r) => (r as { status: string }).status))].sort() : undefined });
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await wait(10);
  }
}

describe('zero-downtime deploy (ROADMAP-2 goal 186)', () => {
  it('two app versions run side by side during a deploy with no failed request', async () => {
    const dbDir = mkdtempSync(join(tmpdir(), 'pledge-deploy-db-'));
    dirs.push(dbDir);
    const dbFile = join(dbDir, 'app.sqlite');
    const migrator = await openSqlite(dbFile);
    await runMigrations(migrator, [M1]);

    // v1 live behind the balancer.
    const db1 = await openSqlite(dbFile);
    handlers.__deploy_v1 = appHandler(1, db1);
    const v1Exits: number[] = [];
    const v1 = startNodeServer({ config: makeApp('v1'), port: 0, hostname: '127.0.0.1', shutdownDrainMs: 120, shutdownExit: (c) => v1Exits.push(c) });
    const v1Port = await listen(v1);
    const lb = loadBalancer();
    const lbPort = await listen(lb.server);
    lb.add(v1Port);
    await until(() => lb.readyPorts().length === 1);

    // Traffic for the whole deploy: reads and writes, recording every outcome.
    const outcomes: Array<{ ok: boolean; version?: number; status: number; method: string }> = [];
    let running = true;
    const client = (async () => {
      let n = 0;
      while (running) {
        const post = n++ % 3 === 0;
        try {
          const r = await call(lbPort, post ? 'POST' : 'GET', '/orders', post ? JSON.stringify({ total: n }) : undefined);
          const ok = post ? r.status === 201 : r.status === 200;
          outcomes.push({ ok, status: r.status, method: post ? 'POST' : 'GET', version: ok ? (JSON.parse(r.body) as { version: number }).version : undefined });
        } catch {
          outcomes.push({ ok: false, status: 0, method: post ? 'POST' : 'GET' });
        }
      }
    })();
    await until(() => outcomes.length >= 20);

    // Deploy step 1: v2's expand migration runs while v1 is serving.
    expect(checkMigrationSafety([M1, M2])).toEqual([]);
    expect((await runMigrations(migrator, [M1, M2])).applied).toEqual(['0002_order_status']);

    // Step 2: v2 starts and joins the balancer: both versions serve at once.
    const db2 = await openSqlite(dbFile);
    handlers.__deploy_v2 = appHandler(2, db2);
    const v2 = startNodeServer({ config: makeApp('v2'), port: 0, hostname: '127.0.0.1', shutdownExit: () => {} });
    const v2Port = await listen(v2);
    lb.add(v2Port);
    const overlapStart = outcomes.length;
    await until(() => {
      const seen = outcomes.slice(overlapStart).filter((o) => o.ok);
      return seen.filter((o) => o.version === 1).length >= 10 && seen.filter((o) => o.version === 2).length >= 10;
    });

    // Step 3: drain v1. Readiness goes 503 at once; the balancer stops
    // routing to it; in-flight requests finish; then it exits 0.
    const drained = shutdownNodeServer(v1, 'deploy');
    await until(() => v1Exits.length === 1, 5000);
    await drained;
    expect(v1Exits).toEqual([0]);
    lb.remove(v1Port);
    const afterDrain = outcomes.length;
    await until(() => outcomes.length >= afterDrain + 20);
    running = false;
    await client;

    // No request failed at any point of the deploy.
    expect(outcomes.filter((o) => !o.ok)).toEqual([]);
    // Only v2 answers once v1 has drained.
    expect(new Set(outcomes.slice(afterDrain + 2).map((o) => o.version))).toEqual(new Set([2]));
    // v1's writes during the overlap got the expand column's default; v2 reads both.
    const final = await call(v2Port, 'GET', '/orders');
    expect(JSON.parse(final.body)).toMatchObject({ version: 2, statuses: ['open', 'paid'] });
    expect(outcomes.some((o) => o.method === 'POST' && o.version === 1)).toBe(true);
    expect(outcomes.some((o) => o.method === 'POST' && o.version === 2)).toBe(true);

    await lb.close();
    await new Promise<void>((r) => v2.close(() => r()));
    for (const d of [db1, db2, migrator]) await d.close();
  }, 30000);
});
