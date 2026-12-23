/** Tracing from the environment, health checks that hang, and API routes in an app with locales. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EL, get, handlerFor, testApp } from '../../../test/app';
import { errorPage } from './error-page';
import { createHealthCheck } from './health';
import { withSpan } from './tracing';
import { startTracingFromEnv } from './tracing-env';
import { generateConnectionId } from '../../ws/src/index';

afterEach(() => vi.restoreAllMocks());

describe('startTracingFromEnv', () => {
  it('sends spans to the collector named by the standard variables', async () => {
    const received: Array<{ url?: string; auth?: string; body: string }> = [];
    const collector = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; }).on('end', () => { received.push({ url: req.url, auth: req.headers.authorization, body }); res.end('{}'); });
    });
    await new Promise<void>((r) => collector.listen(0, '127.0.0.1', r));
    try {
      const stop = startTracingFromEnv({
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}/`, OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer%20abc',
        OTEL_SERVICE_NAME: 'shop', OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=prod',
      });
      await withSpan('HTTP GET /', {}, async () => 1);
      await stop?.();
    } finally {
      collector.closeAllConnections();
      await new Promise((r) => collector.close(r));
    }
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ url: '/v1/traces', auth: 'Bearer abc' });
    for (const part of ['HTTP GET /', 'shop', 'deployment.environment']) expect(received[0].body).toContain(part);
  });

  it('is off without an endpoint, and says once when the collector is away', async () => {
    expect(startTracingFromEnv({})).toBeUndefined();
    expect(startTracingFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c', OTEL_SDK_DISABLED: 'true' })).toBeUndefined();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(startTracingFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: 'collector:4318' })).toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    const stop = startTracingFromEnv({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://c.test/x' }, async () => { throw new Error('ECONNREFUSED'); });
    for (let i = 0; i < 3; i++) {
      await withSpan('a', {}, async () => 1);
      await vi.advanceTimersByTimeAsync(5000);
    }
    vi.useRealTimers();
    await stop?.();
    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenLastCalledWith('[pledgestack] traces do not reach http://c.test: ECONNREFUSED');
  });
});

it('a health check that hangs counts as failed, and does not hold up the answer', async () => {
  const health = createHealthCheck({ timeoutMs: 20, checks: { db: () => new Promise<boolean>(() => {}), disk: () => true, bad: () => { throw new Error('x'); } } });
  expect(await health.check()).toMatchObject({ status: 'degraded', checks: { db: false, disk: true, bad: false } });
});

it('the built-in error page escapes its texts', () => {
  const html = errorPage(false, 400, '<b>', '<img src=x onerror=alert(1)>');
  expect(html).not.toMatch(/<b>|<img/);
  expect(html).toContain('&lt;img src=x');
});

it("a layout's title names pages without one (F-20)", async () => {
  const app = testApp({ 'app/layout.tsx': `${EL}export const metadata = { title: 'Ops' }; export default ({ children }) => el('html', { children: el('body', { children }) });`, 'app/page.tsx': `${EL}export default () => el('p', { children: 'x' });` });
  try {
    const res = await handlerFor(app)(get('/'));
    expect(await new Response(res.body as BodyInit).text()).toContain('<title>Ops</title>');
  } finally {
    app.remove();
  }
});

it('API routes answer without a locale in the address; pages still go to one', async () => {
  const app = testApp({ 'app/about/page.tsx': 'export default () => null;', 'app/api/hook/route.ts': "export const POST = () => new Response('got it');" }, { i18n: { locales: ['en', 'fr'], defaultLocale: 'en', localePrefix: 'always' } as never });
  try {
    const handler = handlerFor(app);
    const res = await handler(get('/api/hook', {}, 'POST'));
    expect([res.status, await new Response(res.body as BodyInit).text()]).toEqual([200, 'got it']);
    expect((await handler(get('/about', { 'accept-language': 'fr' }))).headers.Location).toBe('/fr/about');
    expect((await handler(get('/en/api/hook', {}, 'POST'))).status).toBe(200);
  } finally {
    app.remove();
  }
});

it('WebSocket connection ids cannot be guessed', () => {
  expect(generateConnectionId()).toMatch(/^ws_[0-9a-f]{8}-[0-9a-f]{4}-4/);
});
