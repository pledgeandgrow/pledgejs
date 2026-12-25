import { describe, expect, it } from 'vitest';
import { createQueue, memoryJobBackend } from './jobs';
import { createWebhookSender, validateEndpointUrl } from './outbound-webhooks';
import { webhook } from './webhooks';

function setup(respond: (req: Request, n: number) => Promise<Response> | Response) {
  let clock = 1_700_000_000_000;
  const now = () => clock;
  const backend = memoryJobBackend();
  const queue = createQueue({ backend, now });
  const calls: Request[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const req = new Request(url as string, init);
    calls.push(req.clone());
    return respond(req, calls.length);
  }) as typeof fetch;
  const sender = createWebhookSender({ queue, now, fetch: fakeFetch, retry: { attempts: 3, baseDelayMs: 1000, factor: 2 } });
  return { sender, queue, backend, calls, advance: (ms: number) => { clock += ms; } };
}

describe('outbound webhooks (ROADMAP-2 goal 173)', () => {
  it('signature: each delivery is signed with the endpoint secret and verifies with webhook("generic")', async () => {
    const received: unknown[] = [];
    let secret = '';
    const t = setup(async (req) => webhook('generic', (e) => { received.push(e.payload); }, { secret, now: () => 1_700_000_000_000 })(req));
    const ep = await t.sender.addEndpoint({ tenantId: 'acme', url: 'https://hooks.example.com/in', events: ['order.paid'] });
    secret = ep.secret;
    expect(ep.secret).toMatch(/^whsec_[A-Za-z0-9_-]{32}$/);
    const [id] = await t.sender.send('acme', 'order.paid', { orderId: 'o_1', total: { amount: '10.00', currency: 'EUR' } });
    await t.queue.drain();
    expect(received).toEqual([{ id, type: 'order.paid', created: 1_700_000_000, data: { orderId: 'o_1', total: { amount: '10.00', currency: 'EUR' } } }]);
    const req = t.calls[0];
    expect(req.method).toBe('POST');
    expect(req.headers.get('x-webhook-id')).toBe(id);
    expect(req.headers.get('x-webhook-signature')).toMatch(/^sha256=[a-f0-9]{64}$/);
    // A receiver with another secret, or a tampered body, refuses it.
    const body = await req.clone().text();
    const wrong = await webhook('generic', () => undefined, { secret: 'whsec_other', now: () => 1_700_000_000_000 })(new Request(req.url, { method: 'POST', headers: req.headers, body }));
    expect(wrong.status).toBe(401);
    const tampered = await webhook('generic', () => undefined, { secret, now: () => 1_700_000_000_000 })(new Request(req.url, { method: 'POST', headers: req.headers, body: body.replace('o_1', 'o_2') }));
    expect(tampered.status).toBe(401);
    // A rotated secret signs the next delivery.
    secret = await t.sender.rotateSecret(ep.id);
    await t.sender.send('acme', 'order.paid', { orderId: 'o_2' });
    await t.queue.drain();
    expect(received).toHaveLength(2);
  });

  it('retry: failures are retried with backoff, then dead-lettered', async () => {
    const t = setup((_req, n) => new Response(null, { status: n < 3 ? 503 : 200 }));
    const ep = await t.sender.addEndpoint({ tenantId: 'acme', url: 'https://hooks.example.com/in', events: ['*'] });
    await t.sender.send('acme', 'invoice.created', { n: 1 });
    await t.queue.drain();
    expect(t.calls).toHaveLength(1);
    t.advance(999);
    await t.queue.drain();
    expect(t.calls).toHaveLength(1); // not before the backoff delay
    t.advance(1);
    await t.queue.drain();
    t.advance(2000);
    await t.queue.drain();
    expect(t.calls).toHaveLength(3);
    // All three attempts carried the same delivery id (receivers dedupe on it).
    expect(new Set(t.calls.map((c) => c.headers.get('x-webhook-id'))).size).toBe(1);
    const [job] = [...t.backend.jobs.values()];
    expect(job.status).toBe('done');

    const dead = setup(() => { throw new TypeError('connect ECONNREFUSED'); });
    const ep2 = await dead.sender.addEndpoint({ tenantId: 'acme', url: 'https://down.example.com/', events: ['*'] });
    await dead.sender.send('acme', 'invoice.created', {});
    for (let i = 0; i < 5; i++) { await dead.queue.drain(); dead.advance(10_000); }
    const [deadJob] = [...dead.backend.jobs.values()];
    expect(deadJob).toMatchObject({ status: 'failed', attempts: 3, lastError: 'connect ECONNREFUSED' });
    expect((await dead.sender.deliveries(ep2.id)).map((a) => a.attempt)).toEqual([3, 2, 1]);
    expect(ep.id).not.toBe(ep2.id);
  });

  it('delivery log per endpoint: status, attempt, duration and error, newest first, no bodies or secrets', async () => {
    const t = setup((req) => new Response(null, { status: req.url.includes('bad') ? 500 : 204 }));
    const good = await t.sender.addEndpoint({ tenantId: 'acme', url: 'https://good.example.com/', events: ['order.paid'] });
    const bad = await t.sender.addEndpoint({ tenantId: 'acme', url: 'https://bad.example.com/', events: ['order.paid', 'order.refunded'] });
    const other = await t.sender.addEndpoint({ tenantId: 'globex', url: 'https://good.example.com/', events: ['*'] });
    await t.sender.send('acme', 'order.paid', { secretish: 'card-of-the-customer' });
    await t.sender.send('acme', 'order.refunded', {});
    await t.queue.drain();
    const goodLog = await t.sender.deliveries(good.id);
    expect(goodLog).toHaveLength(1);
    expect(goodLog[0]).toMatchObject({ endpointId: good.id, eventType: 'order.paid', attempt: 1, ok: true, status: 204 });
    const badLog = await t.sender.deliveries(bad.id);
    expect(badLog.map((a) => [a.eventType, a.ok, a.status, a.error])).toEqual([
      ['order.refunded', false, 500, 'HTTP 500'],
      ['order.paid', false, 500, 'HTTP 500'],
    ]);
    // Tenants are separate; nothing was sent to globex.
    expect(await t.sender.deliveries(other.id)).toEqual([]);
    const all = JSON.stringify([goodLog, badLog]);
    expect(all).not.toContain('card-of-the-customer');
    expect(all).not.toContain(good.secret);
    // Disabled endpoints get nothing.
    await t.sender.endpoints.update(good.id, { enabled: false });
    expect(await t.sender.send('acme', 'order.paid', {})).toHaveLength(1);
  });

  it('validates endpoints and event types', async () => {
    expect(() => validateEndpointUrl('http://hooks.example.com/')).toThrow(/https/);
    expect(() => validateEndpointUrl('https://u:p@hooks.example.com/')).toThrow(/credentials/);
    expect(() => validateEndpointUrl('https://hooks.example.com/#x')).toThrow(/fragment/);
    expect(() => validateEndpointUrl('not a url')).toThrow(/absolute/);
    expect(validateEndpointUrl('http://localhost:4000/in', { allowInsecureLocalhost: true })).toBe('http://localhost:4000/in');
    const t = setup(() => new Response(null));
    await expect(t.sender.addEndpoint({ tenantId: 'acme', url: 'https://x.example.com', events: [] })).rejects.toThrow(/event types/);
    await expect(t.sender.send('acme', '*', {})).rejects.toThrow(/invalid event type/);
  });

  it('the default transport refuses private and loopback targets', async () => {
    const queue = createQueue({ backend: memoryJobBackend() });
    const sender = createWebhookSender({ queue, retry: { attempts: 1 }, allowInsecureLocalhost: true });
    const ep = await sender.addEndpoint({ tenantId: 'acme', url: 'http://127.0.0.1:9/in', events: ['*'] });
    await sender.send('acme', 'ping', {});
    await queue.drain();
    const [attempt] = await sender.deliveries(ep.id);
    expect(attempt.ok).toBe(false);
    expect(attempt.status).toBeUndefined();
  });
});
