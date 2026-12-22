import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import type { PledgeConfig, ActionAuditEvent } from 'pledgestack-shared';
import { hmacSha256Hex, sha256Hex } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { serverAction } from './actions';
import { createServerFn } from './server-fn';

/**
 * SECURITY-100 Section B — server actions & RPC surface (goals 11–20).
 *
 * Covers: session-bound timestamped pledge_at tokens (11/12), action-arg
 * caps (13), registry allowlisting (14), prod error generalization (15),
 * result serialization hygiene (17), POST-only method lock (18),
 * per-action rate-limit buckets (19), and the actionAudit hook (20).
 */

const SECRET = 'test-section-b-secret';
const ROUTE_JS = `
export async function GET() {
  return new Response('<!doctype html><html><body><form method="post"></form></body></html>', {
    headers: { 'content-type': 'text/html' },
  });
}
`;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  delete process.env.PLEDGE_SECRET;
});

function makeApp(extra: Partial<PledgeConfig> = {}): { root: string; config: PledgeConfig } {
  const root = mkdtempSync(join(tmpdir(), 'pledge-actsec-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  const appDir = join(root, 'app');
  mkdirSync(join(appDir, 'hello'), { recursive: true });
  writeFileSync(join(appDir, 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(appDir, 'hello', 'route.ts'), ROUTE_JS);
  mkdirSync(join(root, '.pledge', 'server', 'hello'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'hello', 'route.js'), ROUTE_JS);
  const config = {
    rootDir: root,
    appDir: 'app',
    publicDir: 'public',
    outDir: '.pledge',
    defaultRuntime: 'node',
    rsc: false,
    tailwind: false,
    output: 'standalone',
    csrf: false,
    rateLimit: false,
    ...extra,
  } as unknown as PledgeConfig;
  return { root, config };
}

function req(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return {
    // A plain-HTTP, non-loopback host (dev on a LAN address): the framework's
    // cookies keep their plain names there. Loopback is covered below.
    url: new URL(`http://192.168.1.20:3000${path}`),
    method: init.method ?? 'GET',
    headers: { host: '192.168.1.20:3000', ...(init.headers ?? {}) },
    body: init.body ?? null,
  };
}

function actionReq(
  actionId: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  return req('/__pledge__/action', {
    method: init.method ?? 'POST',
    headers: {
      'content-type': 'application/json',
      'x-pledge-action-id': actionId,
      ...(init.headers ?? {}),
    },
    body: init.body ?? '{"args":[]}',
  });
}

/** Forge a v2 action token exactly as the issuer does — tests know the secret. */
function forgeToken(opts: { iat?: number; session?: string; csrf?: string; mac?: string } = {}): string {
  const iat = opts.iat ?? Date.now();
  // Binding parts mirror ACTION_TOKEN_BIND_COOKIES order:
  // [__Host-pledge_session, __pledge_session, __Host-pledge_csrf, __pledge_csrf].
  const parts = ['', opts.session ?? '', '', opts.csrf ?? ''];
  const binding = parts.every((p) => p === '') ? '' : sha256Hex(parts.join('|'));
  const mac = opts.mac ?? hmacSha256Hex(SECRET, `pledge-action-endpoint|v2|${iat}|${binding}`);
  return `v2.${iat}.${mac}`;
}

function actionIdOf(fn: unknown): string {
  return (fn as { __pledgeActionId: string }).__pledgeActionId;
}

describe('B-11/12: session-bound, timestamped action token', () => {
  beforeEach(() => {
    process.env.PLEDGE_SECRET = SECRET;
  });

  it('issues a v2 pledge_at cookie on HTML responses when a secret is configured', async () => {
    const { config } = makeApp();
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(req('/hello'));
    expect(res.status).toBe(200);
    const cookie = (res.cookies ?? []).find((c) => c.startsWith('pledge_at='));
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/^pledge_at=v2\.\d+\.[0-9a-f]{64}/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
  });

  it('rejects action POSTs without a token and accepts a valid anonymous token', async () => {
    const { config } = makeApp();
    let ran = 0;
    const act = serverAction(async () => { ran++; return 'ok'; }, { id: 'sec-b#token' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const id = actionIdOf(act);

    const noToken = await handler(actionReq(id));
    expect(noToken.status).toBe(403);
    expect(ran).toBe(0);

    const ok = await handler(actionReq(id, {
      headers: { cookie: `pledge_at=${forgeToken()}` },
    }));
    expect(ok.status).toBe(200);
    expect(ran).toBe(1);
  });

  it('binds the token to the session cookie — a token from another session jar is rejected', async () => {
    const { config } = makeApp();
    let ran = 0;
    const act = serverAction(async () => { ran++; return 'ok'; }, { id: 'sec-b#bound' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const id = actionIdOf(act);

    // Token issued while session=AAA verifies under AAA.
    const own = await handler(actionReq(id, {
      headers: { cookie: `pledge_at=${forgeToken({ session: 'AAA' })}; __pledge_session=AAA` },
    }));
    expect(own.status).toBe(200);
    expect(ran).toBe(1);

    // Same token replayed under a different session → binding mismatch.
    const stolen = await handler(actionReq(id, {
      headers: { cookie: `pledge_at=${forgeToken({ session: 'AAA' })}; __pledge_session=BBB` },
    }));
    expect(stolen.status).toBe(403);
    expect(ran).toBe(1);

    // Session-bound token with the session cookie absent also fails.
    const noSession = await handler(actionReq(id, {
      headers: { cookie: `pledge_at=${forgeToken({ session: 'AAA' })}` },
    }));
    expect(noSession.status).toBe(403);
  });

  it('rejects stale, future-dated, v1-format, and malformed tokens', async () => {
    const { config } = makeApp();
    const act = serverAction(async () => 'ok', { id: 'sec-b#stale' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const id = actionIdOf(act);
    const post = (token: string) =>
      handler(actionReq(id, { headers: { cookie: `pledge_at=${token}` } }));

    // Issued 25h ago — past the 24h window.
    expect((await post(forgeToken({ iat: Date.now() - 25 * 60 * 60 * 1000 }))).status).toBe(403);
    // Future-dated iat.
    expect((await post(forgeToken({ iat: Date.now() + 60_000 }))).status).toBe(403);
    // Old v1 static-format token (would have passed under the previous scheme).
    expect((await post(hmacSha256Hex(SECRET, 'pledge-action-endpoint'))).status).toBe(403);
    // Garbage / truncated / bad-mac tokens.
    expect((await post('garbage')).status).toBe(403);
    expect((await post('v2.123')).status).toBe(403);
    expect((await post(forgeToken({ mac: '0'.repeat(64) }))).status).toBe(403);
  });

  it('uses __Host-pledge_at (Secure, Path=/, no Domain) on https and accepts only that name there', async () => {
    const { config } = makeApp();
    let ran = 0;
    const act = serverAction(async () => { ran++; return 'ok'; }, { id: 'sec-b#hostprefix' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const https = <T extends { url: URL }>(r: T): T => ({ ...r, url: new URL(r.url.pathname, 'https://localhost:3000') });

    const page = await handler(https(req('/hello')));
    const cookie = (page.cookies ?? []).find((c) => c.startsWith('__Host-pledge_at='));
    expect(cookie).toMatch(/^__Host-pledge_at=v2\.\d+\.[0-9a-f]{64}/);
    expect(cookie).toContain('; Secure');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toMatch(/domain=/i);
    expect((page.cookies ?? []).some((c) => c.startsWith('pledge_at='))).toBe(false);

    const id = actionIdOf(act);
    const token = forgeToken();
    // The plain name is not accepted on a Secure request: a sibling subdomain
    // could plant it, while __Host- cookies can only come from this origin.
    const plain = await handler(https(actionReq(id, { headers: { cookie: `pledge_at=${token}` } })));
    expect(plain.status).toBe(403);
    const host = await handler(https(actionReq(id, { headers: { cookie: `__Host-pledge_at=${token}` } })));
    expect(host.status).toBe(200);
    expect(ran).toBe(1);
  });

  it('plain http://localhost uses the production names in Chrome and Firefox, the plain names in Safari', async () => {
    const { config } = makeApp();
    const { handler } = createRequestHandler({ config, isDev: true });
    const local = (ua: string) => ({ ...req('/hello'), url: new URL('http://localhost:3000/hello'), headers: { host: 'localhost:3000', 'user-agent': ua } });
    const names = async (ua: string) => ((await handler(local(ua))).cookies ?? []).map((c) => c.split('=')[0]).sort();
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
    const safari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    const iosChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1';
    expect(await names(chrome)).toEqual(['__Host-pledge_at', '__Host-pledge_ct']);
    expect(await names(firefox)).toEqual(['__Host-pledge_at', '__Host-pledge_ct']);
    expect(await names(safari)).toEqual(['pledge_at', 'pledge_ct']);
    expect(await names(iosChrome)).toEqual(['pledge_at', 'pledge_ct']);
  });

  it('uses __Host-pledge_at under NODE_ENV=production even behind a TLS-terminating proxy', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { config } = makeApp();
      const { handler } = createRequestHandler({ config, isDev: false });
      const page = await handler(req('/hello'));
      const names = (page.cookies ?? []).map((c) => c.split('=')[0]);
      expect(names).toContain('__Host-pledge_at');
      expect(names).not.toContain('pledge_at');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('skips token enforcement entirely when no secret is configured', async () => {
    delete process.env.PLEDGE_SECRET;
    const { config } = makeApp();
    const act = serverAction(async () => 'ok', { id: 'sec-b#nosecret' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(actionReq(actionIdOf(act)));
    expect(res.status).toBe(200);
  });
});

describe('B-13: action argument caps', () => {
  it('rejects bodies over the byte cap, args arrays over the count cap, and deep nesting', async () => {
    const { config } = makeApp();
    const act = serverAction(async () => 'ok', { id: 'sec-b#caps' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const id = actionIdOf(act);

    const big = await handler(actionReq(id, { body: `{"args":["${'x'.repeat(300 * 1024)}"]}` }));
    expect(big.status).toBe(413);

    const many = await handler(actionReq(id, { body: `{"args":[${'0,'.repeat(17)}0]}` }));
    expect(many.status).toBe(400);

    // 12 levels of nesting — past the depth cap of 10.
    const deep = await handler(actionReq(id, { body: `{"args":[${'['.repeat(12)}1${']'.repeat(12)}]}` }));
    expect(deep.status).toBe(400);

    const ok = await handler(actionReq(id, { body: '{"args":[[1,{"a":[2]}]]}' }));
    expect(ok.status).toBe(200);
  });
});

describe('B-14: action-id allowlist', () => {
  it('rejects unknown ids with a uniform 404 (no id echo)', async () => {
    const { config } = makeApp();
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(actionReq('action_evil#probe'));
    expect(res.status).toBe(404);
    expect(res.body).not.toContain('action_evil');
  });

  it('dispatches both registered server functions and legacy actions', async () => {
    const { config } = makeApp();
    const fn = createServerFn({ id: 'sec-b#sfn' }).handler(async () => 'fn-result');
    const fnId = (fn as unknown as { __pledgeServerFn: { id: string } }).__pledgeServerFn.id;
    const act = serverAction(async () => 'act-result', { id: 'sec-b#legacy' });
    const { handler } = createRequestHandler({ config, isDev: false });

    const fnRes = await handler(actionReq(fnId));
    expect(fnRes.status).toBe(200);
    expect(fnRes.body).toContain('fn-result');

    const actRes = await handler(actionReq(actionIdOf(act)));
    expect(actRes.status).toBe(200);
    expect(actRes.body).toContain('act-result');
  });
});

describe('B-15/17: error bodies and result serialization', () => {
  it('does not leak internal error details in production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { config } = makeApp();
      const act = serverAction(async () => { throw new Error('db password=hunter2'); }, { id: 'sec-b#err' });
      const { handler } = createRequestHandler({ config, isDev: false });
      const res = await handler(actionReq(actionIdOf(act)));
      expect(res.status).toBe(500);
      expect(res.body).toBe('{"message":"Action failed"}');
      expect(res.body).not.toContain('hunter2');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('in dev, carries the location and code frame for the overlay (goal 118)', async () => {
    process.env.PLEDGE_DEV_SSR_LOADER = '0';
    try {
      const { root, config } = makeApp();
      writeFileSync(join(root, 'app', 'refund.ts'), 'export function refund() {\n  throw new Error("refund failed");\n}\n');
      const act = serverAction(async () => {
        const err = new Error('refund failed');
        err.stack = `Error: refund failed\n    at refund (${join(root, 'app', 'refund.ts')}:2:9)`;
        throw err;
      }, { id: 'sec-b#deverr' });
      const { handler } = createRequestHandler({ config, isDev: true });
      const res = await handler(actionReq(actionIdOf(act)));
      expect(res.status).toBe(500);
      const body = JSON.parse(String(res.body));
      expect(body.message).toBe('refund failed');
      expect(body.devError).toMatchObject({ file: 'app/refund.ts', line: 2, column: 9 });
      expect(body.devError.frame).toContain('> 2 |   throw new Error("refund failed");');
    } finally {
      delete process.env.PLEDGE_DEV_SSR_LOADER;
    }
  });

  it('sanitizes prototype-pollution keys out of action results', async () => {
    const { config } = makeApp();
    const act = serverAction(
      async () => JSON.parse('{"__proto__":{"polluted":true},"ok":2}'),
      { id: 'sec-b#proto' },
    );
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(actionReq(actionIdOf(act)));
    expect(res.status).toBe(200);
    expect(res.body).not.toContain('__proto__');
    expect(res.body).toContain('"ok":2');
  });
});

describe('B-18: RPC endpoint is POST-only', () => {
  it.each(['GET', 'PUT', 'DELETE', 'PATCH'])('rejects %s with 405 + Allow: POST', async (method) => {
    const { config } = makeApp();
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(req('/__pledge__/action', { method }));
    expect(res.status).toBe(405);
    expect(res.headers.Allow).toBe('POST');
  });

  it('answers OPTIONS with 204 advertising POST only', async () => {
    const { config } = makeApp();
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(req('/__pledge__/action', { method: 'OPTIONS' }));
    expect(res.status).toBe(204);
    expect(res.headers['Access-Control-Allow-Methods']).toBe('POST');
  });
});

describe('B-19: per-action rate-limit buckets', () => {
  it('a hot action exhausts its own bucket without starving other actions', async () => {
    const { config } = makeApp({ rateLimit: { maxTokens: 2, refillRate: 0.0001 } });
    const actA = serverAction(async () => 'A', { id: 'sec-b#rl-a' });
    const actB = serverAction(async () => 'B', { id: 'sec-b#rl-b' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const idA = actionIdOf(actA);
    const idB = actionIdOf(actB);

    expect((await handler(actionReq(idA))).status).toBe(200);
    expect((await handler(actionReq(idA))).status).toBe(200);
    // Third call on A exceeds the per-action bucket.
    expect((await handler(actionReq(idA))).status).toBe(429);
    // B still has its own bucket.
    expect((await handler(actionReq(idB))).status).toBe(200);
    expect((await handler(actionReq(idB))).status).toBe(200);
    expect((await handler(actionReq(idB))).status).toBe(429);
  });
});

describe('B-20: actionAudit hook', () => {
  it('receives success, failure, and unknown-action events', async () => {
    const events: ActionAuditEvent[] = [];
    const { config } = makeApp({ actionAudit: (e) => { events.push(e); } });
    const ok = serverAction(async () => 'ok', { id: 'sec-b#audit-ok' });
    const bad = serverAction(async () => { throw new Error('nope'); }, { id: 'sec-b#audit-bad' });
    const { handler } = createRequestHandler({ config, isDev: false });

    await handler(actionReq(actionIdOf(ok)));
    await handler(actionReq(actionIdOf(bad)));
    await handler(actionReq('action_ghost#x'));

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ actionId: actionIdOf(ok), kind: 'action', ok: true, status: 200 });
    expect(events[1]).toMatchObject({ actionId: actionIdOf(bad), kind: 'action', ok: false, status: 500 });
    expect(events[2]).toMatchObject({ kind: 'unknown', ok: false, status: 404 });
  });

  it('a throwing audit hook never breaks the action', async () => {
    const { config } = makeApp({
      actionAudit: () => { throw new Error('audit sink down'); },
    });
    const act = serverAction(async () => 'ok', { id: 'sec-b#audit-throw' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(actionReq(actionIdOf(act)));
    expect(res.status).toBe(200);
  });
});

describe('B-16: server-only marker', () => {
  it('throws when evaluated in a client context', async () => {
    await expect(import('./server-only')).rejects.toThrow(/Client Component module/);
  });

  it('is reachable through both package export maps', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const serverPkg = JSON.parse(
      readFileSync(join(here, '..', 'package.json'), 'utf-8'),
    ) as { exports: Record<string, unknown> };
    const cliPkg = JSON.parse(
      readFileSync(join(here, '..', '..', 'cli', 'package.json'), 'utf-8'),
    ) as { exports: Record<string, unknown> };
    expect(serverPkg.exports['./server-only']).toBeDefined();
    expect(cliPkg.exports['./server-only']).toBeDefined();
  });
});

describe('SECURITY-100 #36: action content-type gate normalizes variants', () => {
  it.each([
    'application/json',
    'application/json; charset=utf-8',
    'Application/JSON',
    'APPLICATION/JSON;charset=UTF-8',
  ])('accepts %s', async (ct) => {
    const { config } = makeApp();
    const act = serverAction(async () => 'ok', { id: 'sec-d#ct-ok' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(actionReq(actionIdOf(act), { headers: { 'content-type': ct } }));
    expect(res.status).toBe(200);
  });

  it.each([
    'text/plain',
    'text/html',
    '',
    // A "simple" type that only *mentions* JSON in a parameter (no preflight).
    'text/plain;a=application/json',
    'application/jsonx',
    'text/plain; application/x-www-form-urlencoded',
  ])(
    'rejects %s with 415 before parsing',
    async (ct) => {
      const { config } = makeApp();
      const act = serverAction(async () => 'ran', { id: 'sec-d#ct-bad' });
      const { handler } = createRequestHandler({ config, isDev: false });
      const res = await handler(actionReq(actionIdOf(act), { headers: { 'content-type': ct } }));
      expect(res.status).toBe(415);
      expect(res.body).not.toContain('ran');
    },
  );

  // ROADMAP goal 63: form posts are a separate, token-gated path — the
  // action id comes from the `$pledge_action` field (the JSON-RPC header is
  // ignored) and a double-submit CSRF token is required, so a form body
  // shaped like an RPC call never dispatches.
  it.each(['application/x-www-form-urlencoded', 'multipart/form-data; boundary=x'])(
    'a %s body shaped like an RPC call never dispatches',
    async (ct) => {
      const { config } = makeApp();
      let ran = false;
      const act = serverAction(async () => { ran = true; return 'ran'; }, { id: 'sec-d#ct-form' });
      const { handler } = createRequestHandler({ config, isDev: false });
      const res = await handler(actionReq(actionIdOf(act), { headers: { 'content-type': ct }, body: 'args=%5B%5D' }));
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expect(ran).toBe(false);
    },
  );
});

describe('SECURITY-100 #55: no raw HTML-form path to actions (form CSRF parity)', () => {
  it('a classic cross-site form post (urlencoded, no token) never dispatches', async () => {
    process.env.PLEDGE_SECRET = SECRET;
    const { config } = makeApp();
    let ran = false;
    const act = serverAction(async () => { ran = true; return 'ok'; }, { id: 'sec-f#form' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(actionReq(actionIdOf(act), {
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' },
      body: 'args=%5B%5D',
    }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(ran).toBe(false);
  });

  it('even a JSON post without the pledge_at cookie is refused when a secret is configured', async () => {
    process.env.PLEDGE_SECRET = SECRET;
    const { config } = makeApp();
    let ran = false;
    const act = serverAction(async () => { ran = true; return 'ok'; }, { id: 'sec-f#form-json' });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(actionReq(actionIdOf(act)));
    expect(res.status).toBe(403);
    expect(ran).toBe(false);
  });
});
