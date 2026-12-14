/**
 * ROADMAP-2 goal 182: health, readiness and graceful shutdown. A SIGTERM
 * arrives while a request and a background job are in flight: readiness
 * turns 503 at once, the listener closes after the drain delay, the request
 * still completes, the job finishes, and only then does the process exit 0.
 *
 * On Linux/macOS the test sends a real SIGTERM to its own process (the
 * handler is registered, so the default kill is replaced). Windows has no
 * deliverable SIGTERM for a Node process (`process.kill` terminates it), so
 * there the same handler is invoked through `process.emit('SIGTERM')`.
 */
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { createQueue } from '@pledgestack/kit';
import { startNodeServer } from './node';
import { onShutdown, setupGracefulShutdown } from './graceful-shutdown';

const SLOW_ROUTE = `export async function GET() { await globalThis.__goal182Gate; return new Response('done', { status: 200 }); }`;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-shutdown-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'slow'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'slow', 'route.ts'), SLOW_ROUTE);
  mkdirSync(join(root, '.pledge', 'server', 'slow'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'slow', 'route.js'), SLOW_ROUTE);
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

function get(port: number, path: string): Promise<{ status: number; body: string; connection?: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, connection: res.headers.connection }));
    });
    r.on('error', reject);
    r.end();
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sendSigterm(): void {
  if (process.platform === 'win32') process.emit('SIGTERM');
  else process.kill(process.pid, 'SIGTERM');
}

describe('graceful shutdown (ROADMAP-2 goal 182)', () => {
  it('SIGTERM during a request: readiness 503, listener closes, the request and a running job finish, then exit(0)', async () => {
    const requestGate = deferred();
    const jobGate = deferred();
    (globalThis as { __goal182Gate?: Promise<void> }).__goal182Gate = requestGate.promise;

    const queue = createQueue();
    const jobDone: string[] = [];
    const report = queue.job<{ id: string }>('report', async ({ id }) => {
      await jobGate.promise;
      jobDone.push(id);
    });

    const exits: number[] = [];
    const log: string[] = [];
    const server: Server = startNodeServer({
      config: makeApp(), port: 0, hostname: '127.0.0.1',
      shutdownDrainMs: 250,
      onShutdown: [async () => { log.push('jobs: draining'); await queue.shutdown(); log.push('jobs: drained'); }],
      shutdownExit: (code) => { log.push(`exit ${code}`); exits.push(code); },
    });
    const port = await new Promise<number>((resolve) => server.on('listening', () => resolve((server.address() as AddressInfo).port)));

    // Before: live and ready.
    expect((await get(port, '/health')).status).toBe(200);
    expect(JSON.parse((await get(port, '/health')).body).status).toBe('healthy');
    expect(await get(port, '/ready')).toMatchObject({ status: 200 });

    // A request and a job are in flight.
    const inflight = get(port, '/slow');
    await report.enqueue({ id: 'q4' });
    const running = queue.tick();
    await tick(50);

    sendSigterm();
    await tick(20);

    // Readiness flips at once; liveness stays up while draining.
    const ready = await get(port, '/ready');
    expect(ready.status).toBe(503);
    expect(JSON.parse(ready.body)).toEqual({ status: 'shutting-down' });
    expect(ready.connection).toBe('close');

    // After the drain delay the listener is closed: new connections fail.
    await tick(400);
    await expect(get(port, '/ready')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(exits).toEqual([]);

    // The in-flight request completes normally.
    requestGate.resolve();
    const res = await inflight;
    expect(res).toMatchObject({ status: 200, body: 'done' });

    // Still waiting for the running job.
    await tick(50);
    expect(log).toContain('jobs: draining');
    expect(exits).toEqual([]);
    jobGate.resolve();
    await running;
    await tick(50);
    expect(jobDone).toEqual(['q4']);
    expect(log).toEqual(['jobs: draining', 'jobs: drained', 'exit 0']);
    expect(exits).toEqual([0]);
  });

  it('with nothing in flight, shutdown runs the hooks and exits 0 straight away (once)', async () => {
    const exits: number[] = [];
    const hooks: string[] = [];
    const g = setupGracefulShutdown({
      logger: () => {},
      onShutdown: [() => { hooks.push('a'); }, () => { throw new Error('hook failure is logged, not fatal'); }, () => { hooks.push('c'); }],
      exit: (code) => exits.push(code),
    });
    // App code registers its own hook (e.g. queue.shutdown) process-wide.
    const off = onShutdown(() => { hooks.push('app'); });
    void g.shutdown('SIGTERM');
    void g.shutdown('SIGINT');
    expect(g.isShuttingDown()).toBe(true);
    await tick(30);
    expect(hooks).toEqual(['a', 'c', 'app']);
    expect(exits).toEqual([0]);
    off();
    g.dispose();
  });

  it('times out to exit(1) when an in-flight request never completes', async () => {
    const exits: number[] = [];
    const g = setupGracefulShutdown({ timeout: 80, logger: () => {}, exit: (code) => exits.push(code) });
    const listeners: Record<string, () => void> = {};
    g.trackRequest({} as never, { on: (ev: string, fn: () => void) => { listeners[ev] = fn; }, setHeader: () => {}, headersSent: false } as never);
    expect(g.getInflightCount()).toBe(1);
    void g.shutdown('SIGTERM');
    await tick(150);
    expect(exits).toEqual([1]);
    g.dispose();
  });

  it('queue.shutdown() stops polling and resolves at once when no job is running', async () => {
    const queue = createQueue({ pollMs: 10 });
    queue.start();
    await queue.shutdown();
    let ran = 0;
    queue.job('late', () => { ran++; });
    await tick(40);
    expect(ran).toBe(0);
  });
});
