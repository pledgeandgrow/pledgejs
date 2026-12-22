import { describe, expect, it } from 'vitest';
import { genericSignatureHeaders, memoryIdempotencyStore, stripeSignatureHeader, webhook } from './webhooks';

const SECRET = 'whsec_test_secret';
const NOW = 1_750_000_000;
const body = JSON.stringify({ id: 'evt_123', type: 'checkout.session.completed', data: { object: { id: 'cs_1' } } });

function stripeReq(raw: string, header: string): Request {
  return new Request('http://localhost/webhooks/stripe', { method: 'POST', body: raw, headers: { 'stripe-signature': header, 'content-type': 'application/json' } });
}

describe("webhook('stripe', handler) (ROADMAP goal 72)", () => {
  it('verifies the Stripe t=,v1= signature and delivers the event', async () => {
    const seen: string[] = [];
    const h = webhook('stripe', (e) => { seen.push(`${e.type}:${e.id}`); }, { secret: SECRET, now: () => NOW * 1000 });
    const res = await h(stripeReq(body, stripeSignatureHeader(body, SECRET, NOW)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(seen).toEqual(['checkout.session.completed:evt_123']);
  });

  it('rejects bad signatures, tampered bodies, wrong secrets and missing headers', async () => {
    let calls = 0;
    const h = webhook('stripe', () => { calls++; }, { secret: SECRET, now: () => NOW * 1000 });
    const sig = stripeSignatureHeader(body, SECRET, NOW);
    expect((await h(stripeReq(body.replace('cs_1', 'cs_2'), sig))).status).toBe(401);
    expect((await h(stripeReq(body, stripeSignatureHeader(body, 'other', NOW)))).status).toBe(401);
    expect((await h(stripeReq(body, 'garbage'))).status).toBe(400);
    expect((await h(new Request('http://localhost/', { method: 'POST', body }))).status).toBe(400);
    expect(calls).toBe(0);
  });

  it('rejects timestamps outside the tolerance window (replay protection)', async () => {
    let calls = 0;
    const h = webhook('stripe', () => { calls++; }, { secret: SECRET, toleranceSeconds: 300, now: () => NOW * 1000 });
    const old = NOW - 301;
    const res = await h(stripeReq(body, stripeSignatureHeader(body, SECRET, old)));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/replay/);
    expect((await h(stripeReq(body, stripeSignatureHeader(body, SECRET, NOW + 301)))).status).toBe(401);
    expect(calls).toBe(0);
  });

  it('is idempotent by event id; a failed handler releases the claim so retries work', async () => {
    const store = memoryIdempotencyStore(() => NOW * 1000);
    let calls = 0;
    let fail = true;
    const h = webhook('stripe', () => {
      calls++;
      if (fail) throw new Error('db down');
    }, { secret: SECRET, store, now: () => NOW * 1000 });
    const req = () => stripeReq(body, stripeSignatureHeader(body, SECRET, NOW));
    expect((await h(req())).status).toBe(500);
    fail = false;
    expect((await h(req())).status).toBe(200);
    const dup = await h(req());
    expect(dup.status).toBe(200);
    expect(await dup.json()).toEqual({ received: true, duplicate: true });
    expect(calls).toBe(2);
  });

  it('supports the generic HMAC scheme', async () => {
    const seen: unknown[] = [];
    const h = webhook<{ type: string }>('generic', (e) => { seen.push(e.payload.type); }, { secret: SECRET, now: () => NOW * 1000 });
    const raw = JSON.stringify({ type: 'invoice.paid' });
    const headers = genericSignatureHeaders('msg_1', raw, SECRET, NOW);
    expect((await h(new Request('http://localhost/', { method: 'POST', body: raw, headers }))).status).toBe(200);
    expect((await h(new Request('http://localhost/', { method: 'POST', body: raw + ' ', headers }))).status).toBe(401);
    expect(seen).toEqual(['invoice.paid']);
    expect(() => webhook('stripe', () => {}, { secret: '' })).toThrow(/secret/);
  });

  it('answers 413 for an oversized chunked body without buffering it (PJK-20)', async () => {
    let calls = 0;
    const h = webhook('stripe', () => { calls++; }, { secret: SECRET, maxBytes: 1024, now: () => NOW * 1000 });
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 1000) return controller.close();
        controller.enqueue(new Uint8Array(512));
      },
    });
    const req = new Request('http://localhost/', {
      method: 'POST',
      body: stream,
      headers: { 'stripe-signature': 't=1,v1=00' },
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    expect(req.headers.get('content-length')).toBeNull();
    expect((await h(req)).status).toBe(413);
    expect(pulled).toBeLessThan(10);
    expect(calls).toBe(0);
  });

  it('reports handler crashes through onError before answering 500 (PJK-20)', async () => {
    const errors: unknown[] = [];
    const boom = new Error('db down');
    const h = webhook('stripe', () => { throw boom; }, { secret: SECRET, now: () => NOW * 1000, onError: (e) => errors.push(e) });
    expect((await h(stripeReq(body, stripeSignatureHeader(body, SECRET, NOW)))).status).toBe(500);
    expect(errors).toEqual([boom]);
    // WebhookErrors (bad signature etc.) are expected traffic, not reported.
    expect((await h(stripeReq(body, 'garbage'))).status).toBe(400);
    expect(errors).toHaveLength(1);
  });
});
