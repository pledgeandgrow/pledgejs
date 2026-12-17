import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recordAccessCheck, type PledgeConfig, type PledgeRequest } from 'pledgestack-shared';
import { requireAuth } from 'pledgestack-auth';
import { createRequestHandler } from './handler';
import { addEvidence, accessEvidenceEnabled, ACCESS_EVIDENCE_FILE } from './access-evidence';
import { runWithRequestContext } from './server-utils';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  delete process.env.PLEDGE_ACCESS_EVIDENCE;
});

// A route module in a temp dir cannot import the framework, so it records the
// way recordAccessCheck does: through the request-scope hook.
const ROUTE_JS = `
const slot = () => globalThis[Symbol.for('pledgestack.requestScope')]('pledge:access-checks', () => []);
export async function POST(req) {
  const signedIn = (req.headers.get('cookie') ?? '').includes('session=ok');
  slot().push({ kind: 'session', passed: signedIn });
  if (!signedIn) return new Response('no', { status: 401 });
  return new Response('ok');
}
`;

describe('runtime access evidence', () => {
  it('framework guards record into the request scope', async () => {
    const req = { method: 'GET', url: new URL('http://x/'), headers: {}, cookies: {}, params: {}, searchParams: {} } as unknown as PledgeRequest;
    await runWithRequestContext(req, async () => {
      requireAuth({ userId: 'u' } as never);
      expect(() => requireAuth(null)).toThrow();
      recordAccessCheck('permission', true, 'orders.read');
    });
    expect((req as unknown as { _scoped: Map<string, unknown> })._scoped.get('pledge:access-checks')).toEqual([
      { kind: 'session', passed: true }, { kind: 'session', passed: false }, { kind: 'permission', detail: 'orders.read', passed: true },
    ]);
    // Outside a request: nothing recorded, nothing thrown.
    expect(() => recordAccessCheck('session', true)).not.toThrow();
  });

  it('the server writes per-route evidence when enabled', async () => {
    process.env.PLEDGE_ACCESS_EVIDENCE = '1';
    const root = mkdtempSync(join(tmpdir(), 'pledge-evidence-'));
    dirs.push(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    mkdirSync(join(root, 'app', 'api', 'sync'), { recursive: true });
    writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
    writeFileSync(join(root, 'app', 'api', 'sync', 'route.ts'), ROUTE_JS);
    mkdirSync(join(root, '.pledge', 'server', 'api', 'sync'), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', 'api', 'sync', 'route.js'), ROUTE_JS);
    const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', rateLimit: false, csrf: false } as unknown as PledgeConfig;
    const { handler } = createRequestHandler({ config, isDev: false });
    const post = (cookie?: string) => handler({ url: new URL('http://localhost:3000/api/sync'), method: 'POST', headers: { host: 'localhost:3000', ...(cookie ? { cookie } : {}) }, body: '{}' });
    expect((await post('session=ok')).status).toBe(200);
    expect((await post()).status).toBe(401);
    await new Promise((r) => setTimeout(r, 1200));
    const doc = JSON.parse(readFileSync(join(root, ACCESS_EVIDENCE_FILE), 'utf8'));
    expect(doc.routes['app/api/sync/route.ts'].POST).toMatchObject({ requests: 2, statuses: { 200: 1, 401: 1 }, checks: { session: { passed: 1, failed: 1 } } });
  });

  it('is on in dev, off in production unless asked', () => {
    expect(accessEvidenceEnabled(true, {})).toBe(true);
    expect(accessEvidenceEnabled(false, {})).toBe(false);
    expect(accessEvidenceEnabled(false, { PLEDGE_ACCESS_EVIDENCE: '1' })).toBe(true);
    expect(accessEvidenceEnabled(true, { PLEDGE_ACCESS_EVIDENCE: '0' })).toBe(false);
    const doc = { schema: 'pledge-access-evidence/v1' as const, routes: {} };
    addEvidence(doc, 'a.ts', 'GET', 200, [{ kind: 'permission', detail: 'x', passed: false }]);
    expect(doc.routes).toMatchObject({ 'a.ts': { GET: { requests: 1, checks: { 'permission:x': { passed: 0, failed: 1 } } } } });
  });
});
