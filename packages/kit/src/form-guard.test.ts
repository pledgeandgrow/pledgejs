import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { action } from './action';
import { createAuditLog, MemoryAuditSink } from './audit';
import { CSRF_FIELD, CSRF_HOST_COOKIE, GUARD_FIELD, POW_FIELD } from './constants';
import { difficultyFor, GUARD_ERROR, memoryGuardStore, redisGuardStore, type FormGuard, type FormProtection, type GuardStore, type RedisGuardClient } from './form-guard';
import { checkPow, leadingZeroBits, sha256, solvePow } from './pow';
import { Form, GuardFields } from './react';
import { defineSchema, f } from './schema';
import { createHash } from 'node:crypto';

const CSRF = 'c'.repeat(43);
const Contact = defineSchema('contacts', { name: f.string({ min: 2 }), message: f.text() });

function setup(protect: Omit<FormProtection, 'now' | 'store'> = {}, store?: (now: () => number) => GuardStore) {
  let clock = 1_000_000;
  const sink = new MemoryAuditSink();
  const sent: unknown[] = [];
  const contact = action(
    {
      name: 'contact.send',
      input: Contact,
      protect: { secret: 's'.repeat(32), powBits: 4, ...protect, now: () => clock, store: store ? store(() => clock) : memoryGuardStore({ now: () => clock }) },
      audit: { log: createAuditLog({ sinks: [sink] }) },
    },
    (input) => {
      sent.push(input);
      return { sent: true };
    },
  );
  return {
    contact,
    sink,
    sent,
    tick: (ms: number) => (clock += ms),
    issue: (over: { userId?: string; ip?: string; csrfToken?: string } = {}) => contact.issueGuard({ csrfToken: CSRF, ip: '203.0.113.9', ...over }),
  };
}

async function post(guard: FormGuard, fields: Record<string, string> = {}, opts: { cookie?: string; solve?: boolean } = {}): Promise<Request> {
  const body = new FormData();
  body.set(CSRF_FIELD, CSRF);
  body.set(GUARD_FIELD, guard.token);
  body.set('name', 'Ada');
  body.set('message', 'Hello there');
  if (opts.solve !== false && guard.difficulty > 0) body.set(POW_FIELD, await solvePow(guard.challenge, guard.difficulty));
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request('https://app.test/actions/contact', { method: 'POST', body, headers: { cookie: `${CSRF_HOST_COOKIE}=${opts.cookie ?? CSRF}` } });
}

describe('proof of work', () => {
  it('matches node:crypto SHA-256 and counts leading zero bits', () => {
    for (const s of ['', 'abc', 'pledge-pow|x|1', 'é'.repeat(80)]) {
      expect(Buffer.from(sha256(s)).toString('hex')).toBe(createHash('sha256').update(s).digest('hex'));
    }
    expect(leadingZeroBits(new Uint8Array([0, 0x0f, 0xff]))).toBe(12);
    expect(leadingZeroBits(new Uint8Array([0x80]))).toBe(0);
  });

  it('solves and checks a puzzle; a wrong nonce fails', async () => {
    const nonce = await solvePow('challenge', 10);
    expect(checkPow('challenge', nonce, 10)).toBe(true);
    expect(checkPow('other', nonce, 16)).toBe(false);
    expect(checkPow('challenge', 'not-a-number', 1)).toBe(false);
  });

  it('raises the difficulty with recent failures, up to the cap', () => {
    const r = { powBits: 12, maxPowBits: 18 };
    expect(difficultyFor(r, 0)).toBe(12);
    expect(difficultyFor(r, 1)).toBe(14);
    expect(difficultyFor(r, 7)).toBe(18);
    expect(difficultyFor(r, 1000)).toBe(18);
    expect(difficultyFor({ powBits: 0, maxPowBits: 22 }, 0)).toBe(0);
    expect(difficultyFor({ powBits: 0, maxPowBits: 22 }, 3)).toBeGreaterThan(0);
  });
});

describe('action({ protect })', () => {
  it('accepts an honest submission and hands out the next guard', async () => {
    const t = setup();
    const guard = await t.issue();
    t.tick(3000);
    const r = await t.contact.handleRequest(await post(guard), { ip: '203.0.113.9' });
    expect(r).toMatchObject({ ok: true, data: { sent: true } });
    expect(t.sent).toEqual([{ name: 'Ada', message: 'Hello there' }]);
    expect(r.nextGuard?.token).toBeTruthy();
    expect(r.nextGuard?.token).not.toBe(guard.token);
  });

  it('refuses a replayed token', async () => {
    const t = setup();
    const guard = await t.issue();
    t.tick(3000);
    const req = await post(guard);
    expect(await t.contact.handleRequest(req.clone(), { ip: '203.0.113.9' })).toMatchObject({ ok: true });
    expect(await t.contact.handleRequest(req, { ip: '203.0.113.9' })).toMatchObject({ ok: false, status: 403, error: GUARD_ERROR });
    expect(t.sent).toHaveLength(1);
  });

  it.each([
    ['honeypot', async (g: FormGuard) => post(g, { [g.honeypot]: 'http://spam.example' })],
    ['unknown_field', async (g: FormGuard) => post(g, { is_admin: 'true' })],
    ['wrong_browser', async (g: FormGuard) => post(g, { [CSRF_FIELD]: 'd'.repeat(43) }, { cookie: 'd'.repeat(43) })],
    ['pow_wrong', async (g: FormGuard) => {
      let n = 0;
      while (checkPow(g.challenge, String(n), g.difficulty)) n++;
      return post(g, { [POW_FIELD]: String(n) });
    }],
    ['bad_token', async (g: FormGuard) => post(g, { [GUARD_FIELD]: g.token.slice(0, -2) + 'xx' })],
  ])('refuses %s with the generic error and audits the reason', async (reason, make) => {
    const t = setup();
    const guard = await t.issue();
    t.tick(3000);
    const r = await t.contact.handleRequest(await make(guard), { ip: '203.0.113.9' });
    expect(r).toEqual({ ok: false, status: 403, error: GUARD_ERROR });
    expect(t.sent).toHaveLength(0);
    expect(t.sink.events.at(-1)).toMatchObject({ action: 'contact.send', outcome: 'denied', meta: { guard: reason } });
  });

  it('refuses a submission faster than a person can type', async () => {
    const t = setup();
    const guard = await t.issue();
    t.tick(100);
    expect(await t.contact.handleRequest(await post(guard), { ip: '203.0.113.9' })).toMatchObject({ ok: false, status: 403 });
    expect(t.sink.events.at(-1)?.meta).toMatchObject({ guard: 'too_fast' });
  });

  it('refuses an expired token and one issued for another user', async () => {
    const t = setup({ ttlMs: 60_000 });
    const old = await t.issue();
    t.tick(61_000);
    expect(await t.contact.handleRequest(await post(old), { ip: '203.0.113.9' })).toMatchObject({ ok: false, status: 403 });
    const forBob = await t.issue({ userId: 'bob' });
    t.tick(3000);
    expect(await t.contact.handleRequest(await post(forBob), { ip: '203.0.113.9', user: { id: 'eve', roles: [] } as never })).toMatchObject({ ok: false, status: 403 });
    expect(t.sink.events.map((e) => e.meta?.guard)).toEqual(['expired', 'wrong_user']);
  });

  it('without JavaScript: accepted only after a slower fill when the IP has no failures; never under strict', async () => {
    const t = setup({ powBits: 8 });
    const guard = await t.issue();
    expect(guard.noScript).toBe(true);
    t.tick(3000);
    expect(await t.contact.handleRequest(await post(guard, {}, { solve: false }), { ip: '203.0.113.9' })).toMatchObject({ ok: false });
    const again = await t.issue({ ip: '198.51.100.1' });
    t.tick(6000);
    expect(await t.contact.handleRequest(await post(again, {}, { solve: false }), { ip: '198.51.100.1' })).toMatchObject({ ok: true });

    const s = setup({ preset: 'strict', powBits: 4 });
    const g = await s.issue();
    expect(g.noScript).toBe(false);
    s.tick(10_000);
    expect(await s.contact.handleRequest(await post(g, {}, { solve: false }), { ip: '203.0.113.9' })).toMatchObject({ ok: false, status: 403 });
  });

  it('raises the puzzle for an IP after failures, refuses old easy tokens, then locks out', async () => {
    const t = setup({ powBits: 4, maxPowBits: 12, lockout: { failures: 4 } });
    const easy = await t.issue();
    for (let i = 0; i < 2; i++) {
      const g = await t.issue();
      t.tick(3000);
      await t.contact.handleRequest(await post(g, { [g.honeypot]: 'x' }), { ip: '203.0.113.9' });
    }
    const harder = await t.issue();
    expect(harder.difficulty).toBeGreaterThan(easy.difficulty);
    t.tick(3000);
    expect(await t.contact.handleRequest(await post(easy), { ip: '203.0.113.9' })).toMatchObject({ ok: false, status: 403 });
    expect(t.sink.events.at(-1)?.meta).toMatchObject({ guard: 'pow_outdated' });
    // Another IP is not affected.
    const other = await t.issue({ ip: '198.51.100.7' });
    expect(other.difficulty).toBe(easy.difficulty);
    await t.contact.handleRequest(await post(harder, { is_admin: '1' }), { ip: '203.0.113.9' });
    const locked = await t.contact.handleRequest(await post(await t.issue()), { ip: '203.0.113.9' });
    expect(locked).toMatchObject({ ok: false, status: 429 });
    expect(t.sink.events.at(-1)?.meta).toMatchObject({ guard: 'locked_out' });
  });

  it('rate-limits per IP', async () => {
    const t = setup({ rateLimit: { perIp: 2 } });
    for (let i = 0; i < 2; i++) {
      const g = await t.issue();
      t.tick(3000);
      expect(await t.contact.handleRequest(await post(g), { ip: '203.0.113.9' })).toMatchObject({ ok: true });
    }
    const g = await t.issue();
    t.tick(3000);
    expect(await t.contact.handleRequest(await post(g), { ip: '203.0.113.9' })).toMatchObject({ ok: false, status: 429 });
  });

  it('refuses "replay" together with "protect", and issueGuard without "protect"', () => {
    expect(() => action({ name: 'x', protect: true, replay: {} }, () => null)).toThrow(/replay/);
    expect(() => action({ name: 'y' }, () => null).issueGuard({ csrfToken: CSRF })).toThrow(/protect/);
  });
});

describe('<Form guard>', () => {
  it('renders the token and a hidden honeypot', async () => {
    const t = setup();
    const guard = await t.issue();
    const html = renderToStaticMarkup(createElement(Form, { action: '/actions/contact', schema: Contact, csrfToken: CSRF, guard }));
    expect(html).toContain(`name="${GUARD_FIELD}"`);
    const honeypot = /<div hidden="" aria-hidden="true">.*?<\/div>/.exec(html)?.[0] ?? '';
    expect(honeypot).toContain(`name="${guard.honeypot}"`);
    expect(honeypot).toContain('tabindex="-1"');
    expect(honeypot).toMatch(/autocomplete="off"/i);
  });
});

/** Fake Redis that runs the store's three scripts by their commands (SET NX PX, INCR + PEXPIRE, GET). */
function fakeRedis(now: () => number): RedisGuardClient & { data: Map<string, { v: number; exp: number }> } {
  const data = new Map<string, { v: number; exp: number }>();
  const live = (k: string) => {
    const e = data.get(k);
    if (e && e.exp <= now()) data.delete(k);
    return data.get(k);
  };
  return {
    data,
    async eval(script, [key], [arg]) {
      if (script.includes("'NX'")) {
        if (live(key)) return 0;
        data.set(key, { v: 1, exp: now() + Number(arg) });
        return 1;
      }
      if (script.includes("'INCR'")) {
        const e = live(key) ?? { v: 0, exp: now() + Number(arg) };
        e.v++;
        data.set(key, e);
        return e.v;
      }
      if (script.includes("'GET'")) return live(key)?.v ?? 0;
      throw new Error(`unexpected script: ${script}`);
    },
  };
}

describe('redisGuardStore', () => {
  it('shares used tokens and failures across instances', async () => {
    let redis: ReturnType<typeof fakeRedis> | undefined;
    const store = (now: () => number) => redisGuardStore({ client: (redis ??= fakeRedis(now)), now });
    const a = setup({}, store);
    const guard = await a.issue();
    a.tick(3000);
    const req = await post(guard);
    expect(await a.contact.handleRequest(req.clone(), { ip: '203.0.113.9' })).toMatchObject({ ok: true });
    // Instance B: same secret, same Redis.
    const b = setup({}, store);
    b.tick(3000);
    expect(await b.contact.handleRequest(req, { ip: '203.0.113.9' })).toMatchObject({ ok: false, status: 403 });
    expect(b.sink.events.at(-1)?.meta).toMatchObject({ guard: 'replayed' });
    expect([...redis!.data.keys()].some((k) => k.startsWith('pledge:fg:used|'))).toBe(true);
    expect([...redis!.data.keys()].some((k) => k.startsWith('pledge:fg:fail|contact.send|ip|'))).toBe(true);
  });

  it('is marked shared, and refuses a client without eval', async () => {
    expect(redisGuardStore({ client: { eval: async () => 1 } }).shared).toBe(true);
    expect(memoryGuardStore().shared).toBe(false);
    await expect(redisGuardStore({ client: {} }).incr('k', 1000)).rejects.toThrow(/eval/);
  });
});

describe('<GuardFields> for plain forms', () => {
  it('renders the token, an empty answer field and the honeypot', async () => {
    const t = setup();
    const guard = await t.issue();
    const html = renderToStaticMarkup(createElement('form', { method: 'post' }, createElement(GuardFields, { guard })));
    expect(html).toContain(`name="${GUARD_FIELD}"`);
    expect(html).toContain(`name="${POW_FIELD}" value=""`);
    expect(html).toContain(`name="${guard.honeypot}"`);
  });
});
