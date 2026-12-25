// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Diagnostic } from './doctor';
import { checkSignInGuards } from './doctor-signin';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function check(files: Record<string, string>, config: Record<string, unknown> = {}): Promise<Diagnostic[]> {
  const rootDir = mkdtempSync(join(tmpdir(), 'pledge-signin-'));
  dirs.push(rootDir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(rootDir, name)), { recursive: true });
    writeFileSync(join(rootDir, name), text);
  }
  const diags: Diagnostic[] = [];
  await checkSignInGuards({ rootDir, appDir: 'app', ...config } as never, diags);
  return diags;
}

const LIB = "export const ok = (p, h) => verifyPassword(p, h);";
const ROUTE = (from: string) => `import { ok } from '${from}';\nexport async function POST(r) { return new Response('', { status: (await ok('a', 'b')) ? 200 : 401 }); }`;

describe('pledge doctor: sign-ins outside the brute-force guard (goal 520)', () => {
  it('names a route on an unknown path, found through its imports', async () => {
    const files = { 'app/api/session/route.ts': ROUTE('../../lib/pw'), 'app/lib/pw.ts': LIB };
    const [d, ...rest] = await check(files);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ level: 'warning', category: 'Auth' });
    expect(d.message).toContain('app/api/session/route.ts checks a password at /api/session');
    expect(d.fix).toContain("authPaths: ['/api/session']");
    expect((await check(files, { authPaths: ['/api/session'] })).map((x) => x.level)).toEqual(['ok']);
  });

  it.each(['sign-in', 'signin', 'login', 'api/login', 'api/v1/auth/login', '(site)/sign-in'])('/%s is covered', async (dir) => {
    expect((await check({ [`app/${dir}/route.ts`]: ROUTE('@/lib/pw'), 'lib/pw.ts': LIB })).map((x) => x.level)).toEqual(['ok']);
  });

  it('names a server action, unless it counts failures itself', async () => {
    const action = (extra: string) => ({ 'app/actions.ts': `'use server';\nexport async function signIn(p) { ${extra} return bcrypt.compare(p, h); }` });
    expect((await check(action('')))[0].message).toContain('app/actions.ts: a server action checks a password');
    expect((await check(action('await lockout.recordFailure(p);'))).map((x) => x.level)).toEqual(['ok']);
  });

  it('names a covered route that never answers 401, and every one when the guard is off', async () => {
    const silent = { 'app/login/route.ts': "export async function POST() { await auth.password!.verify(p, h); return Response.redirect('/login?error=1'); }" };
    expect((await check(silent))[0].message).toContain('never answers 401');
    expect((await check({ 'app/login/route.ts': ROUTE('@/lib/pw'), 'lib/pw.ts': LIB }, { bruteForceProtection: false }))[0].message).toContain('bruteForceProtection is off');
  });

  it('says nothing about an app without passwords, or a password named in a comment', async () => {
    expect(await check({ 'app/api/session/route.ts': '// see verifyPassword(x)\nexport const POST = () => new Response("");' })).toEqual([]);
  });
});
