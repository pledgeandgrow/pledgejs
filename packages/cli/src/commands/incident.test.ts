/**
 * ROADMAP-2 goal 190: incident tooling — one test per command.
 *   pledge sessions revoke --all / --user
 *   pledge auth rotate-secret --revoke-all (key rotation)
 *   pledge maintenance on / off / status
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import { InMemorySecurityStore, SessionManager } from 'pledgestack-auth';
import { startNodeServer } from 'pledgestack-server';
import { IncidentCommandError, maintenanceCommand, sessionsCommand } from './incident';
import { authCommand } from './auth';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'pledge-incident-'));
  dirs.push(d);
  return d;
}

const SECRET = 's'.repeat(48);

describe('pledge sessions revoke (goal 190)', () => {
  it('--all revokes every session in the shared store, on every instance; new sessions still work', async () => {
    const store = new InMemorySecurityStore();
    // Two instances sharing one store.
    const a = new SessionManager({ secret: SECRET, store });
    const b = new SessionManager({ secret: SECRET, store });
    const alice = await a.issueSession({ userId: 'alice' });
    const bob = await b.issueSession({ userId: 'bob' });
    expect(await b.verifySessionAsync(alice)).toMatchObject({ userId: 'alice' });

    const out: string[] = [];
    await sessionsCommand({ session: { secret: SECRET, store } as never }, 'revoke', { all: true, log: (l) => out.push(l), now: Date.now() + 1 });
    expect(out[0]).toMatch(/Revoked every session issued at or before/);

    expect(await a.verifySessionAsync(alice)).toBeNull();
    expect(await b.verifySessionAsync(alice)).toBeNull();
    expect(await a.verifySessionAsync(bob)).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    const fresh = await a.issueSession({ userId: 'alice' });
    expect(await b.verifySessionAsync(fresh)).toMatchObject({ userId: 'alice' });
  });

  it('--user revokes one user only', async () => {
    const store = new InMemorySecurityStore();
    const m = new SessionManager({ secret: SECRET, store });
    const alice = await m.issueSession({ userId: 'alice' });
    const bob = await m.issueSession({ userId: 'bob' });
    await sessionsCommand({ session: { secret: SECRET, store } as never }, 'revoke', { user: 'alice', log: () => {} });
    expect(await m.verifySessionAsync(alice)).toBeNull();
    expect(await m.verifySessionAsync(bob)).toMatchObject({ userId: 'bob' });
  });

  it('refuses where revocation cannot work, saying what to do instead', async () => {
    await expect(sessionsCommand({ session: { secret: SECRET } as never }, 'revoke', { all: true })).rejects.toThrow(/rotate-secret --revoke-all/);
    await expect(sessionsCommand({ session: { secret: SECRET, store: 'memory' } as never }, 'revoke', { all: true })).rejects.toThrow(/restart the server/);
    await expect(sessionsCommand({}, 'revoke', { all: true })).rejects.toThrow(/no `session` block/);
    await expect(sessionsCommand({ session: { store: 'memory' } as never }, 'revoke', {})).rejects.toBeInstanceOf(IncidentCommandError);
    await expect(sessionsCommand({ session: { store: 'memory' } as never }, 'list', { all: true })).rejects.toThrow(/usage/);
  });
});

describe('pledge auth rotate-secret (goal 190: key rotation)', () => {
  it('normal rotation keeps the old secret as previous; --revoke-all drops it, so old sessions die', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: string) => { lines.push(l); });

    await authCommand({ subcommand: 'rotate-secret' });
    const normal = lines.join('\n');
    const newSecret = /PLEDGE_SESSION_SECRET=([0-9a-f]{64})/.exec(normal)![1];
    expect(normal).toContain('PLEDGE_SESSION_PREVIOUS_SECRETS=<current secret>');

    lines.length = 0;
    await authCommand({ subcommand: 'rotate-secret', revokeAll: true });
    const incident = lines.join('\n');
    const incidentSecret = /PLEDGE_SESSION_SECRET=([0-9a-f]{64})/.exec(incident)![1];
    expect(incidentSecret).not.toBe(newSecret);
    expect(incident).toMatch(/do not keep the leaked secret/);
    expect(incident).toContain('pledge sessions revoke --all');

    // What each recipe means for a session signed with the old secret:
    const old = new SessionManager({ secret: SECRET }).createSession({ userId: 'alice' });
    expect(new SessionManager({ secret: newSecret, previousSecrets: [SECRET] }).verifySession(old)).toMatchObject({ userId: 'alice' });
    expect(new SessionManager({ secret: incidentSecret, previousSecrets: [] }).verifySession(old)).toBeNull();
  });
});

describe('pledge maintenance (goal 190)', () => {
  function get(port: number, path: string): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const r = httpRequest({ host: '127.0.0.1', port, path, agent: false }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      });
      r.on('error', reject);
      r.end();
    });
  }

  it('on → every instance answers 503 (probes excepted); off → back to normal; status reports it', async () => {
    const root = tmp();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    mkdirSync(join(root, 'app', 'hello'), { recursive: true });
    mkdirSync(join(root, '.pledge', 'server', 'hello'), { recursive: true });
    const route = `export function GET() { return new Response('hello'); }`;
    writeFileSync(join(root, 'app', 'hello', 'route.ts'), route);
    writeFileSync(join(root, '.pledge', 'server', 'hello', 'route.js'), route);
    const config = {
      rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
      rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
    } as unknown as PledgeConfig;

    const servers: Server[] = [startNodeServer({ config, port: 0, hostname: '127.0.0.1' }), startNodeServer({ config, port: 0, hostname: '127.0.0.1' })];
    const ports = await Promise.all(servers.map((s) => new Promise<number>((resolve) => s.on('listening', () => resolve((s.address() as AddressInfo).port)))));
    const out: string[] = [];
    try {
      for (const p of ports) expect(await get(p, '/hello')).toMatchObject({ status: 200, body: 'hello' });

      maintenanceCommand(config, 'on', { message: 'Back at 14:00 <UTC>', env: {}, log: (l) => out.push(l) });
      expect(existsSync(join(root, '.pledge-maintenance.json'))).toBe(true);
      await new Promise((r) => setTimeout(r, 1100)); // the gate re-reads the file at most once a second

      for (const p of ports) {
        const res = await get(p, '/hello');
        expect(res.status).toBe(503);
        expect(res.headers['retry-after']).toBe('300');
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toContain('Back at 14:00 &lt;UTC&gt;');
        expect((await get(p, '/health')).status).toBe(200);
        expect((await get(p, '/ready')).status).toBe(200);
      }
      maintenanceCommand(config, 'status', { env: {}, log: (l) => out.push(l) });
      expect(out.at(-1)).toMatch(/Maintenance mode is ON since .*: Back at 14:00 <UTC>/);

      maintenanceCommand(config, 'off', { env: {}, log: (l) => out.push(l) });
      await new Promise((r) => setTimeout(r, 1100));
      for (const p of ports) expect(await get(p, '/hello')).toMatchObject({ status: 200, body: 'hello' });
      maintenanceCommand(config, 'status', { env: {}, log: (l) => out.push(l) });
      expect(out.at(-1)).toBe('Maintenance mode is OFF');
    } finally {
      await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    }
  });

  it('PLEDGE_MAINTENANCE_FILE moves the file (read-only containers); bad sub-commands are refused', () => {
    const root = tmp();
    const file = join(tmp(), 'vol', 'maintenance.json');
    maintenanceCommand({ rootDir: root }, 'on', { env: { PLEDGE_MAINTENANCE_FILE: file }, retryAfter: 60, log: () => {}, now: () => new Date('2026-12-12T10:00:00Z') });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ since: '2026-12-12T10:00:00.000Z', retryAfter: 60 });
    expect(existsSync(join(root, '.pledge-maintenance.json'))).toBe(false);
    expect(() => maintenanceCommand({ rootDir: root }, 'maybe', { log: () => {} })).toThrow(/usage/);
  });
});
