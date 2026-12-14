/**
 * ROADMAP-2 goal 163: IP truncation and scrubbing by default in request
 * logs, error reports and traces — a log fixture runs through every output
 * and none of them carries a full IP address, an email address or a token.
 *
 * ROADMAP-2 goal 166: error reports carry no request bodies or cookies
 * unless allowlisted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scrubSensitiveText, type PledgeConfig } from 'pledgestack-shared';
import {
  applyLoggingPrivacy, configureLogger, createRequestLogger, getErrorBuffer, initErrorTracking, logger, reportError, reportRequestError,
  requestForErrorReport,
} from './observability';
import { getSpans, initTracing, recordError, setSpanAttribute, spanAttributeValue, startSpan } from './tracing';
import { createRequestHandler } from './handler';

/** What must never appear in any output. */
const SECRETS = {
  ipv4: '203.0.113.77',
  ipv4b: '198.51.100.23',
  ipv6: '2001:db8:85a3:1:2:3:4:5',
  email: 'ann.lee@example.com',
  emailEncoded: 'bob%40example.org',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1XzQyIn0.c2lnbmF0dXJlLXZhbHVl',
  bearer: 'tok_9f8e7d6c5b4a3f2e1d0c',
  stripe: 'sk_live_51HxYzAbCdEfGhIjKlMnOp',
  github: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  password: 'hunter2hunter2',
  resetToken: 'reset-3f2a9c1e8b7d',
  cookie: 'sess-6a5b4c3d2e1f',
  bodyCard: '4242424242424242',
};

/** The log fixture: what a real app writes while handling a failing login. */
function writeFixture(): void {
  const reqLog = createRequestLogger({ requestId: 'req-1', method: 'POST', path: '/login', ip: SECRETS.ipv4 });
  reqLog.info(`login attempt for ${SECRETS.email} from ${SECRETS.ipv4b}`, { 'x-forwarded-for': `${SECRETS.ipv4}, 10.0.0.1`, 'client.address': SECRETS.ipv6 });
  reqLog.warn('upstream rejected', { detail: `Authorization: Bearer ${SECRETS.bearer}`, url: `/reset?token=${SECRETS.resetToken}&email=${SECRETS.emailEncoded}` });
  logger.error('payment failed', { error: new Error(`card declined for ${SECRETS.email} key=${SECRETS.stripe}`, { cause: new Error(`jwt ${SECRETS.jwt} rejected`) }) });
  logger.info('config', { note: `using ${SECRETS.github}`, raw: `{"password":"${SECRETS.password}"}`, peers: [SECRETS.ipv6, `peer ${SECRETS.ipv4b}`] });
}

function captureStd(fn: () => void | Promise<void>): Promise<string> {
  const lines: string[] = [];
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown) => { lines.push(String(c)); return true; });
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown) => { lines.push(String(c)); return true; });
  const ce = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
    lines.push(a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}\n${x.stack}\ncause: ${String((x as { cause?: { message?: string } }).cause?.message ?? '')}` : String(x))).join(' '));
  });
  return Promise.resolve(fn()).then(() => lines.join('\n')).finally(() => { out.mockRestore(); err.mockRestore(); ce.mockRestore(); });
}

function expectClean(output: string): void {
  for (const [name, value] of Object.entries(SECRETS)) {
    expect(output, `${name} leaked`).not.toContain(value);
  }
}

afterEach(() => {
  configureLogger({});
  initErrorTracking({ type: 'none' });
  initTracing({ enabled: false });
});

describe('goal 163: scrubbing by default', () => {
  it('request logs (JSON, OTel and pretty formats) carry no full IP, email or token', async () => {
    for (const format of [{ otelCompatible: false, prettyPrint: false }, { otelCompatible: true, prettyPrint: false }, { otelCompatible: false, prettyPrint: true }]) {
      configureLogger(format);
      const output = await captureStd(writeFixture);
      expect(output.length).toBeGreaterThan(200);
      expectClean(output);
      // Truncated, not lost: the /24 and /48 remain for abuse analysis.
      expect(output).toContain('203.0.113.0');
      expect(output).toContain('198.51.100.0');
      expect(output).toContain('2001:db8:85a3::');
      expect(output).toContain('[email]');
      expect(output).toContain('[token]');
    }
  });

  it("logging.ip: 'omit' removes addresses from free text too", async () => {
    configureLogger({ otelCompatible: false, prettyPrint: false });
    applyLoggingPrivacy({ logging: { ip: 'omit' } });
    const output = await captureStd(writeFixture);
    expectClean(output);
    expect(output).not.toContain('203.0.113.0');
    expect(output).toContain('[ip]');
  });

  it('error reports get a scrubbed error and context', async () => {
    const sent: Array<{ error: Error; context: unknown }> = [];
    initErrorTracking({ type: 'custom', reportFn: async (error, context) => { sent.push({ error, context }); } });
    const error = new Error(`user ${SECRETS.email} at ${SECRETS.ipv4} sent ${SECRETS.jwt}`, { cause: new Error(`key ${SECRETS.stripe}`) });
    await reportError(error, { ip: SECRETS.ipv4, note: `retry with Bearer ${SECRETS.bearer}` });
    expect(sent).toHaveLength(1);
    const dump = `${sent[0].error.message}\n${sent[0].error.stack}\n${(sent[0].error.cause as Error).message}\n${JSON.stringify(sent[0].context)}\n${JSON.stringify(getErrorBuffer().at(-1)?.context)}`;
    expectClean(dump);
    expect(sent[0].error.message).toBe('user [email] at 203.0.113.0 sent [token]');
    // The caller's error object is not modified.
    expect(error.message).toContain(SECRETS.email);
  });

  it('traces: span names, attributes, URLs and recorded errors are scrubbed; client addresses truncated', () => {
    initTracing({ enabled: true });
    const { span, end } = startSpan(`GET /users/${SECRETS.email}`, {
      'http.url': `https://app.example/reset?token=${SECRETS.resetToken}&next=/home`,
      'http.client_ip': SECRETS.ipv4,
      'db.statement': `SELECT * FROM users WHERE email = '${SECRETS.email}'`,
    });
    setSpanAttribute('auth.header', `Bearer ${SECRETS.bearer}`);
    setSpanAttribute('net.peer.ip', SECRETS.ipv6);
    recordError(new Error(`lookup failed for ${SECRETS.email} with ${SECRETS.github}`));
    end(new Error(`password=${SECRETS.password}`));
    const dump = JSON.stringify(getSpans());
    expectClean(dump);
    expect(span.attributes['http.url']).toBe('https://app.example/reset?token=[filtered]&next=[filtered]');
    expect(span.attributes['http.client_ip']).toBe('203.0.113.0');
    expect(span.attributes['net.peer.ip']).toBe('2001:db8:85a3::');
    expect(spanAttributeValue('http.client_ip', SECRETS.ipv4)).toBe('203.0.113.0');
  });

  it('the request handler logs server errors scrubbed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-scrub-'));
    const route = `export async function GET() { throw new Error('lookup failed for ${SECRETS.email} from ${SECRETS.ipv4} token=${SECRETS.resetToken}'); }\n`;
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    mkdirSync(join(root, 'app', 'boom'), { recursive: true });
    writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
    writeFileSync(join(root, 'app', 'boom', 'route.ts'), route);
    mkdirSync(join(root, '.pledge', 'server', 'boom'), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', 'boom', 'route.js'), route);
    const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc: false, rateLimit: false, csrf: false } as unknown as PledgeConfig;
    try {
      const { handler } = createRequestHandler({ config, isDev: false });
      let status = 0;
      const output = await captureStd(async () => {
        const res = await handler({ url: new URL('http://localhost/boom'), method: 'GET', headers: { host: 'localhost' }, remoteAddress: SECRETS.ipv4 });
        status = res.status;
      });
      expect(status).toBe(500);
      expect(output).toContain('lookup failed for [email] from 203.0.113.0 token=[token]');
      expectClean(output);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('scrubSensitiveText keeps ordinary text', () => {
    const text = 'GET /orders/42 took 12:30:45 ms=318 v1.2.3 status=ok node:internal/x.js:12:34';
    expect(scrubSensitiveText(text)).toBe(text);
    expect(scrubSensitiveText(`from ::ffff:${SECRETS.ipv4b} and fe80::1%eth0`)).toBe('from ::ffff:198.51.100.0 and fe80:0:0::%eth0');
    expect(scrubSensitiveText(`ip ${SECRETS.ipv4}`, { ip: 'full' })).toBe(`ip ${SECRETS.ipv4}`);
  });
});

describe('goal 166: privacy-preserving error reporting', () => {
  const request = {
    method: 'post',
    url: `https://shop.example/checkout?coupon=SUMMER&email=${SECRETS.emailEncoded}`,
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
      cookie: `session=${SECRETS.cookie}; theme=dark`,
      authorization: `Bearer ${SECRETS.bearer}`,
      'x-csrf-token': SECRETS.resetToken,
      'x-forwarded-for': SECRETS.ipv4,
    },
    cookies: { session: SECRETS.cookie, theme: 'dark' },
    body: JSON.stringify({ email: SECRETS.email, card: SECRETS.bodyCard, plan: 'pro', password: SECRETS.password }),
  };

  it('by default a report has method, path, query names and safe headers — no body, cookies or credentials', async () => {
    const sent: Array<{ context: unknown }> = [];
    initErrorTracking({ type: 'custom', reportFn: async (_e, context) => { sent.push({ context }); } });
    await reportError(new Error('checkout failed'), { request, body: request.body, cookies: request.cookies, requestBody: request.body });
    const ctx = sent[0].context as { request: Record<string, unknown> } & Record<string, unknown>;
    expect(ctx.request).toEqual({
      method: 'POST',
      path: '/checkout',
      query: { coupon: '[filtered]', email: '[REDACTED]' },
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0', 'x-forwarded-for': '203.0.113.0' },
    });
    expect(ctx.body).toBeUndefined();
    expect(ctx.cookies).toBeUndefined();
    expect(ctx.requestBody).toBeUndefined();
    expectClean(JSON.stringify(sent));
    expect(JSON.stringify(sent)).not.toContain('SUMMER');
    expect(JSON.stringify(sent)).not.toContain('dark');
  });

  it('allowlisted body fields, cookies, headers and query values are kept — nothing else', async () => {
    const sent: Array<{ context: unknown }> = [];
    initErrorTracking({
      type: 'custom',
      reportFn: async (_e, context) => { sent.push({ context }); },
      allow: { body: ['plan'], cookies: ['theme'], query: ['coupon'], headers: [] },
    });
    await reportError(new Error('checkout failed'), { request });
    const ctx = sent[0].context as { request: Record<string, unknown> };
    expect(ctx.request.body).toEqual({ plan: 'pro' });
    expect(ctx.request.cookies).toEqual({ theme: 'dark' });
    expect(ctx.request.query).toEqual({ coupon: 'SUMMER', email: '[REDACTED]' });
    expectClean(JSON.stringify(sent));
  });

  it('form bodies, Headers objects and non-JSON bodies are handled', () => {
    expect(requestForErrorReport({ body: 'plan=pro&password=x' }, { body: ['plan'] })).toEqual({ body: { plan: 'pro' } });
    expect(requestForErrorReport({ body: new Uint8Array([1, 2, 3]) }, { body: ['plan'] })).toEqual({});
    expect(requestForErrorReport({ headers: new Headers({ Cookie: 'a=b', Accept: 'text/html' }) })).toEqual({ headers: { accept: 'text/html' } });
    expect(requestForErrorReport({ body: { plan: 'pro' } })).toEqual({});
  });

  it('the request handler reports server errors through the same filter', async () => {
    const sent: Array<{ error: Error; context: unknown }> = [];
    initErrorTracking({ type: 'custom', reportFn: async (error, context) => { sent.push({ error, context }); } });
    await reportRequestError('plain string failure', { method: 'GET', url: 'http://x/a?b=c', headers: { cookie: 'session=1' }, body: 'secret-body' });
    expect(sent[0].error.message).toBe('plain string failure');
    expect(sent[0].context).toEqual({ request: { method: 'GET', path: '/a', query: { b: '[filtered]' }, headers: {} } });

    const root = mkdtempSync(join(tmpdir(), 'pledge-report-'));
    const route = `export async function POST() { throw new Error('order failed'); }\n`;
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    mkdirSync(join(root, 'app', 'order'), { recursive: true });
    writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
    writeFileSync(join(root, 'app', 'order', 'route.ts'), route);
    mkdirSync(join(root, '.pledge', 'server', 'order'), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', 'order', 'route.js'), route);
    const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc: false, rateLimit: false, csrf: false } as unknown as PledgeConfig;
    try {
      const { handler } = createRequestHandler({ config, isDev: false });
      await captureStd(async () => {
        await handler({
          url: new URL('http://localhost/order?ref=abc'),
          method: 'POST',
          headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', cookie: `session=${SECRETS.cookie}` },
          body: JSON.stringify({ card: SECRETS.bodyCard }),
        });
        await new Promise((r) => setTimeout(r, 50));
      });
      const report = sent.find((s) => s.error.message === 'order failed');
      expect(report).toBeDefined();
      expect((report!.context as { request: { path: string } }).request.path).toBe('/order');
      expectClean(JSON.stringify(report!.context));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
