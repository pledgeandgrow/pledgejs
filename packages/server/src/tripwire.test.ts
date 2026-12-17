/**
 * Tripwires: decoy paths and a decoy form field. A hit is recorded and
 * answered like any other request, so the prober learns nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ACTION_ENDPOINT, type PledgeConfig, type TripwireEvent } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { actionForm, serverAction } from './actions';
import { DEFAULT_DECOY_PATHS, resolveTripwires } from './tripwire';

const TOKEN = 'c'.repeat(64);
const ran: string[] = [];
const subscribe = serverAction(async (data: FormData) => {
  ran.push(String(data.get('email')));
  return { ok: true };
}, { id: 'tripwire/actions#subscribe' });

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  ran.length = 0;
});

function app(tripwires: PledgeConfig['tripwires']): { handler: ReturnType<typeof createRequestHandler>['handler']; hits: TripwireEvent[] } {
  const root = mkdtempSync(join(tmpdir(), 'pledge-tripwire-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  // The app really serves /admin: it is never a decoy, even when listed.
  mkdirSync(join(root, '.pledge', 'server', 'admin'), { recursive: true });
  mkdirSync(join(root, 'app', 'admin'), { recursive: true });
  const route = 'export function GET() { return new Response("real admin"); }';
  writeFileSync(join(root, 'app', 'admin', 'route.ts'), route);
  writeFileSync(join(root, '.pledge', 'server', 'admin', 'route.js'), route);
  const hits: TripwireEvent[] = [];
  const t = tripwires && typeof tripwires === 'object' ? { ...tripwires, onTrip: (e: TripwireEvent) => hits.push(e) } : tripwires ? { onTrip: (e: TripwireEvent) => hits.push(e) } : tripwires;
  const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', rateLimit: false, tripwires: t } as unknown as PledgeConfig;
  return { handler: createRequestHandler({ config, isDev: false }).handler, hits };
}

const get = (path: string, ip = '203.0.113.9') => ({ url: new URL(`http://localhost:3000${path}`), method: 'GET', headers: { host: 'localhost:3000' }, remoteAddress: ip });
const formPost = (fields: Record<string, string>) => ({
  url: new URL(`http://localhost:3000${ACTION_ENDPOINT}`),
  method: 'POST',
  headers: { host: 'localhost:3000', 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:3000', 'sec-fetch-site': 'same-origin', cookie: `__pledge_csrf=${TOKEN}` },
  body: Buffer.from(new URLSearchParams(fields).toString()),
  remoteAddress: '203.0.113.20',
});

describe('tripwires', () => {
  it('records a decoy path and answers it like any unknown page', async () => {
    const { handler, hits } = app({ paths: ['/admin', '/internal-backup'] });
    const decoy = await handler(get('/wp-login.php'));
    const unknown = await handler(get('/no-such-page'));
    expect(decoy.status).toBe(404);
    expect(decoy.status).toBe(unknown.status);
    expect(String(decoy.body).replace(/nonce-[\w+/=-]+|nonce="[^"]*"/g, '')).toBe(String(unknown.body).replace(/nonce-[\w+/=-]+|nonce="[^"]*"/g, ''));
    await handler(get('/.git/config'));
    await handler(get('/internal-backup/2026.tar'));
    await handler(get('/%2Eenv'));
    expect(hits.map((h) => `${h.kind} ${h.method} ${h.path}`)).toEqual(['path GET /wp-login.php', 'path GET /.git/config', 'path GET /internal-backup/2026.tar', 'path GET /%2Eenv']);
    // Truncated like other logs.
    expect(hits[0].clientIdentifier).toBe('203.0.113.0');
    // A path the app serves is never a decoy.
    const real = await handler(get('/admin'));
    expect(real.status).toBe(200);
    expect(hits).toHaveLength(4);
    expect(unknown.status).toBe(404);
  });

  it('with block, the client gets the not-found page for everything; others do not', async () => {
    const { handler } = app({ block: 60 });
    expect((await handler(get('/admin', '198.51.100.1'))).status).toBe(200);
    await handler(get('/phpmyadmin', '198.51.100.1'));
    expect((await handler(get('/admin', '198.51.100.1'))).status).toBe(404);
    expect((await handler(get('/admin', '198.51.100.2'))).status).toBe(200);
  });

  it('a form post that fills the decoy field is recorded, answered as a success, and the action does not run', async () => {
    const { handler, hits } = app(true);
    const f = actionForm(subscribe, { csrfToken: TOKEN, redirectTo: '/thanks' });
    const bot = await handler(formPost({ ...f.fields, email: 'bot@example.com', [f.decoy]: 'http://spam.example' }));
    expect(bot.status).toBe(303);
    expect(bot.headers.Location).toBe('/thanks');
    expect(ran).toEqual([]);
    expect(hits.map((h) => h.kind)).toEqual(['form-field']);
    // A person leaves it empty: the action runs and never sees the field.
    const person = await handler(formPost({ ...f.fields, email: 'ana@example.com', [f.decoy]: '' }));
    expect(person.status).toBe(303);
    expect(ran).toEqual(['ana@example.com']);
  });

  it('is off unless configured', async () => {
    expect(resolveTripwires({})).toBeNull();
    const { handler, hits } = app(undefined);
    await handler(get('/wp-login.php'));
    expect(hits).toEqual([]);
    expect(DEFAULT_DECOY_PATHS).toContain('/.env');
    expect(resolveTripwires({ tripwires: { defaults: false, paths: ['/x'] } })!.isDecoy('/.env', false)).toBe(false);
  });
});
