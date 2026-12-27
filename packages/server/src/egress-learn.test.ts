import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installEgressLearning, readEgressLearned, recordLearned } from './egress-learn';
import { installEgressAllowlist } from './runtime-security';

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

describe('egress learning mode', () => {
  it('records hosts outside the allowlist, with routes and ports, and ignores loopback', () => {
    const doc = { schema: 'pledge-egress-learned/v1' as const, hosts: [] };
    expect(recordLearned(doc, 'API.Stripe.com', '443', 'app/api/pay/route.ts')).toBe(true);
    expect(recordLearned(doc, 'api.stripe.com', undefined, 'app/api/pay/route.ts')).toBe(false);
    expect(recordLearned(doc, 'api.stripe.com', '', 'app/api/refund/route.ts')).toBe(true);
    expect(recordLearned(doc, 'db.internal', '5432', undefined)).toBe(true);
    expect(recordLearned(doc, 'localhost', '5173', undefined)).toBe(false);
    expect(recordLearned(doc, '127.0.0.1', '3000', undefined)).toBe(false);
    expect(doc.hosts.map((h) => [h.host, h.routes, h.count])).toEqual([
      ['api.stripe.com', ['app/api/pay/route.ts', 'app/api/refund/route.ts'], 3],
      ['db.internal:5432', [], 1],
    ]);
  });

  it('lets the connection go ahead and writes what it saw', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-learn-'));
    dirs.push(root);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
    const lines: string[] = [];
    const restore = installEgressLearning({ rootDir: root, allow: ['allowed.example'], log: (l) => lines.push(l) });
    try {
      expect(await (await fetch('https://not-yet-allowed.example/v1')).text()).toBe('ok');
      await fetch('https://allowed.example/');
    } finally {
      restore();
      globalThis.fetch = realFetch;
    }
    expect(readEgressLearned(root).hosts.map((h) => h.host)).toEqual(['not-yet-allowed.example']);
    expect(lines.join('\n')).toMatch(/not-yet-allowed\.example is not in egress\.allow/);
  });

  it('enforcing mode still refuses (learning is dev only)', async () => {
    const restore = installEgressAllowlist({ allow: ['allowed.example'] });
    try {
      await expect(fetch('https://not-yet-allowed.example/')).rejects.toThrow(/not-yet-allowed/);
    } finally {
      restore();
    }
  });
});
