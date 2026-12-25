import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveRoutes, scanAppDir } from 'pledgestack-core';
import { createMatcher } from 'pledgestack-server';
import { buildAccessInventory, grantCovers, routeInfos, samplePath, type AccessInventory, type AccessInventoryConfig } from './access-inventory';
import { renderAccessMarkdown } from './access-inventory';
import { reportCommand } from './report';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pledge-access-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture-app' }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

async function inventory(root: string, config: Partial<AccessInventoryConfig> = {}): Promise<AccessInventory> {
  const routes = resolveRoutes(await scanAppDir(join(root, 'app')), { rootDir: root, appDir: 'app' } as never);
  return buildAccessInventory({ rootDir: root, ...config }, routeInfos(routes), createMatcher);
}

const entry = (inv: AccessInventory, name: string) => {
  const e = inv.entries.find((x) => x.name === name);
  if (!e) throw new Error(`no entry ${name}: ${inv.entries.map((x) => x.name).join(', ')}`);
  return e;
};
const codes = (inv: AccessInventory) => inv.findings.map((f) => `${f.level} ${f.code}`);

const PERMISSIONS = `import { definePermissions } from 'pledgestack/kit';
export const permissions = definePermissions({
  permissions: ['posts.write', 'posts.read', 'billing.manage', 'reports.export'],
  roles: { editor: ['posts.*'], viewer: ['posts.read'] },
});
`;

/** Auth through an app helper, re-exported through an index, like real apps do. */
const SESSION = `import { UnauthorizedError } from 'pledgestack/kit';
export async function requireUser() {
  const user = await currentUser();
  if (!user) throw new UnauthorizedError();
  return { user, tenant: tenantScope(user.tenantId) };
}
`;

describe('access inventory', () => {
  it('reads declared permissions, delegation, helper guards and layouts', async () => {
    const root = app({
      'app/lib/permissions.ts': PERMISSIONS,
      'app/lib/session.ts': SESSION,
      'app/lib/index.ts': `export * from './session';\nexport { permissions as perms } from './permissions';\n`,
      'app/lib/actions.ts': `import { action } from 'pledgestack/kit';
import { permissions } from './permissions';
export const savePost = action({ name: 'posts.save', permission: 'posts.write', permissions, stepUp: true, confirm: 'DELETE' }, async (input, ctx) => db(ctx.tenant).save(input));
`,
      'app/api/posts/route.ts': `import { savePost } from '../../lib/actions';
import { requireUser, perms } from '../../lib';
export async function GET() {
  const ctx = await requireUser();
  perms.assert(ctx.user, 'posts.read');
  return Response.json([]);
}
export const POST = async (request: Request) => savePost.handleRequest(request, await requireUser());
`,
      'app/admin/layout.tsx': `import { requireUser } from '../lib/session';
export default async function AdminLayout({ children }) { await requireUser(); return children; }
`,
      'app/admin/stats/page.tsx': `export default function Stats() { return <p>stats</p>; }\n`,
      'app/page.tsx': `export default function Home() { return <p>home</p>; }\n`,
    });
    const inv = await inventory(root);

    const save = entry(inv, 'posts.save');
    expect(save).toMatchObject({ kind: 'action', write: true, permissions: ['posts.write'], authenticated: true, tenantScoped: true, audited: true, stepUp: true, confirm: true, replay: false });

    const get = entry(inv, 'GET /api/posts');
    // requireUser() creates a tenant scope, but GET never queries through it.
    expect(get).toMatchObject({ write: false, permissions: ['posts.read'], authenticated: true, tenantScoped: false });
    expect(get.evidence).toEqual(['requireUser() → throws UnauthorizedError', "perms.assert('posts.read')"]);

    // The POST forwards to the action: its permission is the route's.
    expect(entry(inv, 'POST /api/posts')).toMatchObject({ write: true, permissions: ['posts.write'], delegatesTo: ['posts.save'], authenticated: true });

    // A guarded layout protects the pages under it, not the others.
    expect(entry(inv, '/admin/stats')).toMatchObject({ authenticated: true });
    expect(entry(inv, '/admin/stats').evidence[0]).toBe('layout app/admin/layout.tsx → requireUser() → throws UnauthorizedError');
    expect(entry(inv, '/')).toMatchObject({ authenticated: false });

    // Roles: wildcards expand against declared permissions.
    expect(inv.roles).toEqual([
      { role: 'editor', grants: ['posts.*'], effective: ['posts.read', 'posts.write'] },
      { role: 'viewer', grants: ['posts.read'], effective: ['posts.read'] },
    ]);
    expect(inv.permissions.find((p) => p.name === 'posts.write')).toEqual({ name: 'posts.write', grantedTo: ['editor'], usedBy: ['posts.save', 'POST /api/posts'] });

    expect(codes(inv)).toEqual(['warning ACCESS_PERMISSION_UNUSED', 'warning ACCESS_PERMISSION_UNUSED', 'info ACCESS_PUBLIC']);
    expect(inv.findings.filter((f) => f.code === 'ACCESS_PERMISSION_UNUSED').map((f) => f.message)).toEqual([
      'permission billing.manage is declared but nothing requires it.',
      'permission reports.export is declared but nothing requires it.',
    ]);
    expect(inv.findings.find((f) => f.code === 'ACCESS_PUBLIC')?.message).toBe('page / is public: no sign-in or permission check was found.');
  });

  it('names routes without the CSRF check, unless a signature is checked (goal 522)', async () => {
    const root = app({
      'app/api/pay/route.ts': `// SAFETY: signed by the bank
export const csrf = false;
export async function GET() { return new Response('x'); }
export async function POST(request: Request) { const e = stripe.webhooks.constructEvent(await request.text(), 's', secret); return Response.json(e); }
`,
      'app/api/open/route.ts': `export const csrf = false;
export async function PUT() { return new Response(null); }
`,
      'app/api/other/route.ts': `export async function PUT() { return new Response(null); }
`,
    });
    const inv = await inventory(root);
    expect(inv.entries.filter((e) => e.crossSite).map((e) => e.name).sort()).toEqual(['POST /api/pay', 'PUT /api/open']);
    expect(inv.findings.filter((f) => f.code === 'ACCESS_CSRF_ROUTE_OFF').map((f) => f.file)).toEqual(['app/api/open/route.ts']);
  });

  it('flags unguarded writes, missing grants, audit off, computed permissions and disabled CSRF', async () => {
    const root = app({
      'app/lib/permissions.ts': PERMISSIONS,
      'app/lib/actions.ts': `import { action, defineQuery } from 'pledgestack/kit';
import { permissions } from './permissions';
export const subscribe = action({ name: 'newsletter.subscribe' }, async (input) => save(input));
export const refund = action({ name: 'billing.refund', permission: 'billing.refund', permissions, audit: false }, async () => 1);
export const feed = defineQuery({ name: 'posts.feed' }, async () => []);
`,
      'app/api/comments/route.ts': `export async function DELETE(request: Request) { await removeAll(); return new Response(null, { status: 204 }); }
export async function PUT(request: Request, ctx) {
  ctx.permissions.assert(ctx.user, \`posts.\${ctx.kind}\`);
  return new Response(null);
}
`,
      'app/api/webhooks/stripe/route.ts': `import Stripe from 'stripe';
export async function POST(request: Request) {
  const event = stripe.webhooks.constructEvent(await request.text(), request.headers.get('stripe-signature'), secret);
  return Response.json({ ok: true, type: event.type });
}
`,
      'app/page.tsx': `export default function Home() { return <p>home</p>; }\n`,
    });
    const inv = await inventory(root, { csrf: false, rateLimit: false });

    expect(entry(inv, 'POST /api/webhooks/stripe')).toMatchObject({ signature: true, authenticated: false, permissions: [] });
    expect(entry(inv, 'billing.refund')).toMatchObject({ audited: false });
    expect(inv.settings).toEqual({ csrf: 'off', rateLimit: 'off', middleware: null });

    const found = inv.findings.map((f) => `${f.level} ${f.code} ${f.file ?? ''}`.trim());
    expect(found).toEqual([
      'error ACCESS_CSRF_OFF',
      'error ACCESS_PERMISSION_UNGRANTED',
      'error ACCESS_UNGUARDED_WRITE app/api/comments/route.ts',
      'error ACCESS_UNGUARDED_WRITE app/lib/actions.ts',
      'warning ACCESS_RATE_LIMIT_OFF',
      'warning ACCESS_PERMISSION_UNUSED',
      'warning ACCESS_PERMISSION_UNUSED',
      'warning ACCESS_PERMISSION_UNUSED',
      'warning ACCESS_PERMISSION_UNUSED',
      'warning ACCESS_COMPUTED_PERMISSION app/api/comments/route.ts',
      'warning ACCESS_AUDIT_OFF app/lib/actions.ts',
      'warning ACCESS_NO_DECLARED_PERMISSION app/lib/actions.ts',
      'info ACCESS_PUBLIC app/page.tsx',
    ]);
    const msg = (code: string) => inv.findings.filter((f) => f.code === code).map((f) => f.message);
    expect(msg('ACCESS_UNGUARDED_WRITE')).toEqual([
      'route DELETE /api/comments changes state but no permission, sign-in check or signature check was found (add one, or a // PUBLIC: <reason> comment if it is meant to be open).',
      'action newsletter.subscribe changes state but no permission, sign-in check or signature check was found (add one, or a // PUBLIC: <reason> comment if it is meant to be open).',
    ]);
    expect(msg('ACCESS_PERMISSION_UNGRANTED')).toEqual(['permission billing.refund is required by billing.refund but no role grants it: nobody can use them.']);
    expect(msg('ACCESS_NO_DECLARED_PERMISSION')).toEqual(['query posts.feed declares no permission; it relies on checks in its code (none found).']);
  });

  it('applies middleware.ts and its matcher', async () => {
    const root = app({
      'app/middleware.ts': `import { requireAuth } from 'pledgestack/auth';
export const matcher = ['/dashboard/:path*'];
export default async function middleware(req) { requireAuth(await getSession(req)); }
`,
      'app/dashboard/[team]/page.tsx': `export default function Team() { return null; }\n`,
      'app/api/ping/route.ts': `export function POST() { return new Response('pong'); }\n`,
    });
    const inv = await inventory(root);
    expect(inv.settings.middleware).toBe('app/middleware.ts');
    expect(entry(inv, '/dashboard/:team')).toMatchObject({ middleware: true, authenticated: true });
    expect(entry(inv, '/dashboard/:team').evidence).toEqual(["middleware app/middleware.ts (matcher /dashboard/:path*): requireAuth()"]);
    expect(entry(inv, 'POST /api/ping')).toMatchObject({ middleware: false, authenticated: false });
    expect(codes(inv)).toContain('error ACCESS_UNGUARDED_WRITE');
  });

  it('follows serverAction() functions and survives recursive helpers', async () => {
    const root = app({
      'app/lib/fns.ts': `import { serverAction } from 'pledgestack-server';
import { requireRole } from 'pledgestack/auth';
function loop(n: number): number { return n > 0 ? loop(n - 1) : 0; }
export const wipe = serverAction(async () => { loop(3); requireRole(await session(), 'admin'); });
export const ping = serverAction(async () => loop(1), { id: 'health.ping' });
`,
      'app/page.tsx': `export default function Home() { return null; }\n`,
    });
    const inv = await inventory(root);
    expect(entry(inv, 'wipe')).toMatchObject({ kind: 'server-function', authenticated: true, evidence: ["requireRole('admin')"] });
    expect(entry(inv, 'health.ping')).toMatchObject({ kind: 'server-function', authenticated: false });
    expect(inv.findings.filter((f) => f.code === 'ACCESS_UNGUARDED_WRITE').map((f) => f.message)).toEqual([
      'server-function health.ping changes state but no permission, sign-in check or signature check was found (add one, or a // PUBLIC: <reason> comment if it is meant to be open).',
    ]);
  });

  it('binds permission parameters of helpers at each call site', async () => {
    const root = app({
      'app/lib/permissions.ts': PERMISSIONS,
      'app/lib/session.ts': `import { ForbiddenError, UnauthorizedError } from 'pledgestack/kit';
import { permissions } from './permissions';
export async function requireRequest(request: Request, permission?: string) {
  const user = await currentUser(request);
  if (!user) throw new UnauthorizedError();
  if (permission) permissions.assert(user, permission);
  return { user };
}
/** Forwards its own parameter: bound one level further out. */
export function requirePage(permission?: string) {
  const user = currentUser();
  if (permission && !permissions.can(user, permission)) throw new ForbiddenError(permission);
  return requireRequest(new Request('http://x'), permission);
}
`,
      'app/api/posts/route.ts': `import { requireRequest } from '../../lib/session';
export async function GET(request: Request) { await requireRequest(request, 'posts.read'); return Response.json([]); }
export async function POST(request: Request) { await requireRequest(request); return new Response(); }
export async function PUT(request: Request) { await requireRequest(request, pick(request)); return new Response(); }
`,
      'app/admin/page.tsx': `import { requirePage } from '../lib/session';
export default async function Admin() { await requirePage('posts.write'); return null; }
`,
      'app/layout.tsx': `import { permissions } from './lib/permissions';
const NAV = [{ href: '/admin', permission: 'posts.write' }];
export default function Root({ children, user }) {
  return <nav>{NAV.filter((n) => permissions.can(user, n.permission)).map((n) => n.href)}{children}</nav>;
}
`,
    });
    const inv = await inventory(root);
    expect(entry(inv, 'GET /api/posts')).toMatchObject({ permissions: ['posts.read'], authenticated: true });
    expect(entry(inv, 'GET /api/posts').evidence).toEqual(['requireRequest() → throws UnauthorizedError', "requireRequest() → permissions.assert('posts.read')"]);
    // No permission passed: signed in, but no permission is claimed.
    expect(entry(inv, 'POST /api/posts')).toMatchObject({ permissions: [], authenticated: true });
    expect(entry(inv, 'PUT /api/posts').evidence).toContain('requireRequest() → permissions.assert(<computed permission>)');
    // can() guarding a throw enforces, and the forwarded parameter binds too.
    expect(entry(inv, '/admin')).toMatchObject({ permissions: ['posts.write'], authenticated: true });
    expect(entry(inv, '/admin').evidence).toContain("requirePage() → permissions.can('posts.write')");
    // The layout's can() only filters links: it neither guards pages nor warns.
    const codesFound = inv.findings.map((f) => `${f.code} ${f.file ?? ''}`.trim());
    expect(codesFound.filter((c) => c.startsWith('ACCESS_COMPUTED_PERMISSION'))).toEqual(['ACCESS_COMPUTED_PERMISSION app/api/posts/route.ts']);
  });

  it('accepts a // PUBLIC: reason for entries open on purpose', async () => {
    const root = app({
      'app/api/login/route.ts': `// PUBLIC: the sign-in form; rate limited by bruteForceProtection.
export async function POST(request: Request) { return signIn(request); }
`,
      'app/api/contact/route.ts': `/** PUBLIC: anyone may send a message */
export const POST = async (request: Request) => new Response();
export async function DELETE() { return new Response(); }
`,
      'app/login/page.tsx': `// PUBLIC: the sign-in page.
export default function Login() { return null; }
`,
      'app/api/admin/route.ts': `import { requireAuth } from 'pledgestack/auth';
// PUBLIC: copied from the login route by mistake
export async function POST(request: Request) { requireAuth(await session(request)); return new Response(); }
`,
    });
    const inv = await inventory(root);
    expect(entry(inv, 'POST /api/login').publicReason).toBe('the sign-in form; rate limited by bruteForceProtection.');
    expect(entry(inv, 'POST /api/contact').publicReason).toBe('anyone may send a message');
    // The comment covers the statement it sits on, not the whole file.
    expect(entry(inv, 'DELETE /api/contact').publicReason).toBeUndefined();
    expect(entry(inv, '/login').publicReason).toBe('the sign-in page.');
    expect(inv.findings.map((f) => `${f.level} ${f.code} ${f.file}`)).toEqual([
      'error ACCESS_UNGUARDED_WRITE app/api/contact/route.ts',
      'warning ACCESS_PUBLIC_BUT_GUARDED app/api/admin/route.ts',
      'info ACCESS_PUBLIC_BY_INTENT app/api/contact/route.ts',
      'info ACCESS_PUBLIC_BY_INTENT app/api/login/route.ts',
      'info ACCESS_PUBLIC_BY_INTENT app/login/page.tsx',
    ]);
    expect(renderAccessMarkdown(inv)).toContain('| `POST /api/login` | route | — | public | no | no | n/a |');
  });

  it('renders Markdown with the table, roles, findings and evidence', async () => {
    const root = app({
      'app/lib/permissions.ts': PERMISSIONS,
      'app/lib/actions.ts': `import { action } from 'pledgestack/kit';\nimport { permissions } from './permissions';\nexport const a = action({ name: 'posts.save', permission: 'posts.write', permissions }, async () => 1);\n`,
    });
    const md = renderAccessMarkdown(await inventory(root));
    expect(md).toContain('| `posts.save` | action | `posts.write` | yes | no | no | yes |');
    expect(md).toContain('- **editor**: `posts.read`, `posts.write`');
    expect(md).toContain("- `posts.save` (app/lib/actions.ts:3): declares permission 'posts.write'");
  });

  it('pledge report access exits 1 on errors, and on warnings with --check', async () => {
    const clean = app({ 'app/page.tsx': `export default function Home() { return null; }\n` });
    const out = join(clean, 'out.json');
    expect(await reportCommand('access', { rootDir: clean, appDir: 'app' } as never, { output: out })).toBe(0);

    const warned = app({ 'app/lib/q.ts': `import { defineQuery } from 'pledgestack/kit';\nexport const q = defineQuery({ name: 'q' }, async () => []);\n` });
    expect(await reportCommand('access', { rootDir: warned, appDir: 'app' } as never, { output: join(warned, 'o.json') })).toBe(0);
    expect(await reportCommand('access', { rootDir: warned, appDir: 'app' } as never, { output: join(warned, 'o.json'), check: true })).toBe(1);

    const broken = app({ 'app/api/x/route.ts': `export function POST() { return new Response(); }\n` });
    expect(await reportCommand('access', { rootDir: broken, appDir: 'app' } as never, { output: join(broken, 'o.json') })).toBe(1);
    expect(await reportCommand('nope', { rootDir: broken, appDir: 'app' } as never)).toBe(1);
  });

  it('matches route patterns and wildcard grants', () => {
    expect(samplePath('/blog/[slug]/[[...rest]]')).toBe('/blog/x/x');
    expect(samplePath('/docs/[...path]')).toBe('/docs/x');
    expect(grantCovers('*', 'a.b')).toBe(true);
    expect(grantCovers('posts.*', 'posts.read')).toBe(true);
    expect(grantCovers('posts.*', 'postsx.read')).toBe(false);
    expect(grantCovers('posts.read', 'posts.write')).toBe(false);
  });
});

describe('runtime access evidence', () => {
  const evidence = (root: string, routes: Record<string, Record<string, unknown>>) => {
    mkdirSync(join(root, '.pledge'), { recursive: true });
    writeFileSync(join(root, '.pledge', 'access-evidence.json'), JSON.stringify({ schema: 'pledge-access-evidence/v1', routes }));
  };

  it('a write whose check only shows at run time is a warning, not an unguarded-write error', async () => {
    const root = app({
      'app/api/sync/route.ts': `import { check } from '../../lib/opaque';\nexport async function POST(req: Request) { await check(req); return new Response('ok'); }\n`,
      'app/lib/opaque.ts': `export async function check(_r: Request) { const g = (globalThis as any).guard; return g?.(); }\n`,
    });
    expect(codes(await inventory(root))).toContain('error ACCESS_UNGUARDED_WRITE');
    evidence(root, { 'app/api/sync/route.ts': { POST: { requests: 3, statuses: { 200: 2, 401: 1 }, checks: { session: { passed: 2, failed: 1 } }, lastSeen: 'x' } } });
    const inv = await inventory(root);
    expect(codes(inv)).not.toContain('error ACCESS_UNGUARDED_WRITE');
    expect(codes(inv)).toContain('warning ACCESS_GUARD_RUNTIME_ONLY');
    expect(entry(inv, 'POST /api/sync')).toMatchObject({ assurance: 'observed', runtime: { requests: 3 } });
    expect(entry(inv, 'POST /api/sync').evidence.join(' ')).toMatch(/observed at run time over 3 request\(s\): session \(passed 2, failed 1\)/);
  });

  it('a request that skipped every check keeps the error; a guard in code that never ran is reported', async () => {
    const root = app({
      'app/api/sync/route.ts': `export async function POST() { return new Response('ok'); }\n`,
      'app/lib/session.ts': SESSION,
      'app/api/admin/route.ts': `import { requireUser } from '../../lib/session';\nexport async function POST() { await requireUser(); return new Response('ok'); }\n`,
    });
    evidence(root, {
      'app/api/sync/route.ts': { POST: { requests: 2, statuses: { 200: 2 }, checks: {}, lastSeen: 'x' } },
      'app/api/admin/route.ts': { POST: { requests: 1, statuses: { 200: 1 }, checks: {}, lastSeen: 'x' } },
    });
    const inv = await inventory(root);
    expect(codes(inv)).toContain('error ACCESS_UNGUARDED_WRITE');
    expect(entry(inv, 'POST /api/sync').assurance).toBe('unknown');
    expect(codes(inv)).toContain('info ACCESS_GUARD_NOT_OBSERVED');
    expect(entry(inv, 'POST /api/admin').assurance).toBe('code');
  });
});

describe('runtime evidence: session reads', () => {
  it('a session read alone neither guards a write nor triggers guard-not-observed', async () => {
    const root = app({
      'app/api/log/route.ts': `export async function POST() { return new Response('ok'); }\n`,
      'app/lib/session.ts': SESSION,
      'app/api/admin/route.ts': `import { requireUser } from '../../lib/session';\nexport async function POST() { await requireUser(); return new Response('ok'); }\n`,
    });
    mkdirSync(join(root, '.pledge'), { recursive: true });
    writeFileSync(join(root, '.pledge', 'access-evidence.json'), JSON.stringify({ schema: 'pledge-access-evidence/v1', routes: {
      'app/api/log/route.ts': { POST: { requests: 2, statuses: { 200: 2 }, checks: { 'session-read': { passed: 2, failed: 0 } }, lastSeen: 'x' } },
      'app/api/admin/route.ts': { POST: { requests: 1, statuses: { 200: 1 }, checks: { 'session-read': { passed: 1, failed: 0 } }, lastSeen: 'x' } },
    } }));
    const inv = await inventory(root);
    expect(codes(inv)).toContain('error ACCESS_UNGUARDED_WRITE');
    expect(codes(inv)).not.toContain('warning ACCESS_GUARD_RUNTIME_ONLY');
    expect(codes(inv)).not.toContain('info ACCESS_GUARD_NOT_OBSERVED');
    expect(entry(inv, 'POST /api/log').assurance).toBe('unknown');
  });
});
