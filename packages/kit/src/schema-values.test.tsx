/** Values as drivers and forms really deliver them. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createApiClient } from './api-route';
import { Form } from './react';
import { defineSchema, f } from './schema';

it('numbers from Postgres are numbers: pg returns BIGINT as text', () => {
  const S = defineSchema('s', { qty: f.int(), ratio: f.number() });
  expect(S.fromRow({ qty: '5', ratio: 0.5 })).toEqual({ qty: 5, ratio: 0.5 });
});

it('a day that does not exist is refused, not moved into the next month', () => {
  for (const day of ['2026-02-31', '2026-04-31T10:00', '2025-02-29']) expect(f.date().check(day)).toEqual({ ok: false, error: 'Invalid date' });
  for (const day of ['2026-02-28', '2024-02-29', '2026-12-31T23:00:00Z']) expect(f.date().check(day).ok).toBe(true);
});

describe('f.password()', () => {
  const Login = defineSchema('login', { email: f.email(), password: f.password({ min: 8, new: true }) });
  it('is hidden while typed, known to password managers, and never sent back', () => {
    const html = renderToStaticMarkup(<Form schema={Login} action="/login" csrfToken="t" values={{ email: 'a@b.co', password: 'hunter2hunter2' }} />);
    expect(html).toMatch(/<input[^>]*name="password"[^>]*type="password"|<input[^>]*type="password"[^>]*name="password"/);
    expect(html).toMatch(/autocomplete="new-password"/i);
    expect(html).toContain('a@b.co');
    expect(html).not.toContain('hunter2');
  });
  it('keeps spaces, and is personal data', () => {
    expect(Login.parse({ email: 'a@b.co', password: ' eight ch ' })).toMatchObject({ ok: true, value: { password: ' eight ch ' } });
    expect(Login.piiFields).toContain('password');
  });
});

describe('createApiClient', () => {
  const manifest = { get: { method: 'GET', path: '/x' } } as const;
  const hang = ((_url: string, init: RequestInit) => new Promise((_r, reject) => { if (init.signal?.aborted) reject(init.signal.reason as Error); init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error)); })) as unknown as typeof fetch;
  it('gives up on a server that does not answer, or when told to', async () => {
    const client = createApiClient(manifest as never, { fetch: hang, timeoutMs: 20 }) as { get(a?: object): Promise<unknown> };
    await expect(client.get()).rejects.toMatchObject({ name: 'TimeoutError' });
    await expect(client.get({ signal: AbortSignal.abort(new Error('left the page')) })).rejects.toThrow('left the page');
  });
  it("an error carries the server's reason", async () => {
    const client = createApiClient(manifest as never, { fetch: (async () => Response.json({ error: 'Out of stock' }, { status: 409 })) as never }) as { get(): Promise<unknown> };
    await expect(client.get()).rejects.toThrow('API request failed with 409: Out of stock');
  });
});
