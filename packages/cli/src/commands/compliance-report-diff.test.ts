import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config-loader';
import { CAPABILITY_LOCK_FILE } from './capability-diff';
import { DIFF_COMMENT_MARKER, diffExitCode, formatDiffSummary, renderDiffMarkdown, type ReportDiff } from './compliance-report-diff';
import { reportCommand, reportDiffFor } from './report';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function put(root: string, files: Record<string, string | null>): void {
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    if (text === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
}

const lock = (packages: Record<string, string[]>) => JSON.stringify({ lockVersion: 1, packages });

/** The app as committed on the base branch. */
const BASE = {
  'package.json': JSON.stringify({ name: 'shop', version: '1.0.0' }),
  'pledge.config.mjs': `export default { capabilities: { defaultApp: ['db'] }, siteUrl: 'https://shop.example' };\n`,
  [CAPABILITY_LOCK_FILE]: lock({ zod: [] , 'left-pad': ['fs'] }),
  'app/lib/permissions.ts': `import { definePermissions } from '@pledgestack/kit';
export const permissions = definePermissions({
  permissions: ['orders.read', 'orders.refund'],
  roles: { support: ['orders.read', 'orders.refund'], viewer: ['orders.read'] },
});
`,
  'app/lib/schema.ts': `import { defineSchema, f } from '@pledgestack/kit';
export const Customer = defineSchema('customers', {
  id: f.id(),
  email: f.email().pii().encrypted().retain('2y').purpose('billing'),
});
`,
  'app/lib/actions.ts': `import { action } from '@pledgestack/kit';
import { permissions } from './permissions';
export const refund = action({ name: 'orders.refund', permission: 'orders.refund', permissions }, async () => 1);
`,
  'app/api/orders/route.ts': `import { permissions } from '../../lib/permissions';
export async function GET(req) { permissions.assert(await user(req), 'orders.read'); return Response.json([]); }
`,
  'app/api/legacy/route.ts': `export async function POST() { return new Response(); }\n`,
};

/** The pull request: every kind of change, applied to the working tree. */
const HEAD = {
  // The GET check is gone; a new unguarded write appears; the legacy write is removed (a resolved error).
  'app/api/orders/route.ts': `export async function GET() { return Response.json([]); }\n`,
  'app/api/export/route.ts': `export const capabilities = ['net:api.partner.example'] as const;\nexport async function POST() { return new Response(); }\n`,
  'app/api/legacy/route.ts': null,
  // viewer gains the refund permission.
  'app/lib/permissions.ts': BASE['app/lib/permissions.ts'].replace("viewer: ['orders.read']", "viewer: ['orders.read', 'orders.refund']"),
  // The email loses its encryption, and a new field appears.
  'app/lib/schema.ts': BASE['app/lib/schema.ts'].replace('.pii().encrypted()', '.pii()').replace("  email:", "  phone: f.string().pii().retain('1y').purpose('support'),\n  email:"),
  // A new escape hatch.
  'app/page.tsx': `import { unsafeHtml } from 'pledgestack';\nexport default function Home() { return unsafeHtml('<b>x</b>'); }\n`,
  // A dependency gains network access.
  [CAPABILITY_LOCK_FILE]: lock({ zod: [], 'left-pad': ['fs', 'net:evil.example'] }),
  // The config turns rate limiting off.
  'pledge.config.mjs': `export default { capabilities: { defaultApp: ['db'] }, siteUrl: 'https://shop.example', rateLimit: false };\n`,
};

/** A repository with the app in apps/shop (not the repository root), BASE committed, HEAD in the working tree. */
function repo(): { repoDir: string; app: string } {
  const repoDir = mkdtempSync(join(tmpdir(), 'pledge-diff-'));
  dirs.push(repoDir);
  git(repoDir, 'init', '-q', '-b', 'main');
  const app = join(repoDir, 'apps', 'shop');
  put(app, BASE);
  put(repoDir, { '.gitignore': '.pledge/\nnode_modules/\n' });
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-q', '-m', 'base');
  put(app, HEAD);
  return { repoDir, app };
}

const texts = (d: ReportDiff, id: keyof ReportDiff['changes']) => d.changes[id].map((c) => `${c.weakens ? '!' : ' '} ${c.text}`);

describe('pledge report --diff', () => {
  it('lists every security-relevant change since the ref, weakening ones first', async () => {
    const { app } = repo();
    const diff = await reportDiffFor(await loadConfig(app), 'main');

    expect(diff.base.ref).toBe('main');
    expect(diff.base.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(diff.head.dirty).toBe(true);

    expect(texts(diff, 'access')).toEqual([
      '! new route POST /api/export: no guard',
      '! new page /: no guard',
      '! route GET /api/orders: permission orders.read → none',
      '! route GET /api/orders: sign-in check yes → no',
      '! role viewer gains orders.refund',
      '! rate limiting on → off',
      '  route POST /api/legacy removed',
    ]);
    expect(diff.changes.access[0]).toMatchObject({ file: 'app/api/export/route.ts', line: 2 });
    expect(texts(diff, 'personalData')).toEqual([
      '! customers.email: encrypted yes → no',
      '  new personal field customers.phone (kept 1y, purposes support)',
    ]);
    expect(texts(diff, 'network')).toEqual(['! new outbound host api.partner.example (granted by app/api/export/route.ts)']);
    expect(texts(diff, 'dependencies')).toEqual(['! package left-pad gains net:evil.example']);
    // pledge audit counts a granted capability and a config opt-out as escape hatches too.
    expect(texts(diff, 'exceptions')).toEqual([
      '! new escape hatch: granted capabilities: net:api.partner.example, no justification',
      '! new escape hatch: unsafeHtml() trusts raw markup, no justification',
      '! new escape hatch: security opt-out: rate limiting (including the action endpoint) is disabled, no justification',
    ]);
    expect(texts(diff, 'runtime')).toEqual(['! rateLimit on → off', '! new security opt-out: rate limiting (including the action endpoint) is disabled']);
    expect(diff.changes.dataFlows).toEqual([]);
    expect(diff.changes.build).toEqual([]);

    expect(diff.newFindings.filter((f) => f.level !== 'info').map((f) => `${f.level} ${f.code} ${f.file ?? ''}`.trim())).toEqual([
      'error ACCESS_UNGUARDED_WRITE app/api/export/route.ts',
      'warning ACCESS_RATE_LIMIT_OFF',
      // Nothing requires orders.read any more.
      'warning ACCESS_PERMISSION_UNUSED',
      'error EXCEPTION_UNJUSTIFIED app/api/export/route.ts',
      'error EXCEPTION_UNJUSTIFIED app/page.tsx',
      'error EXCEPTION_UNJUSTIFIED pledge.config.mjs',
    ]);
    expect(diff.resolvedFindings.map((f) => `${f.code} ${f.file}`)).toEqual(['ACCESS_UNGUARDED_WRITE app/api/legacy/route.ts']);
    expect(diff.counts).toEqual({ newErrors: 4, newWarnings: 2, resolved: 1, changes: 16, weakening: 14 });
    expect(diffExitCode(diff)).toBe(1);
  });

  it('reports nothing, and passes, when only unrelated code moved', async () => {
    const { repoDir, app } = repo();
    git(repoDir, 'stash', '-u', '-q');
    // Shift every line of a guarded route: moving code is not a change.
    put(app, { 'app/api/orders/route.ts': `\n\n${BASE['app/api/orders/route.ts']}` });
    const diff = await reportDiffFor(await loadConfig(app), 'main');
    expect(diff.counts).toEqual({ newErrors: 0, newWarnings: 0, resolved: 0, changes: 0, weakening: 0 });
    expect(formatDiffSummary(diff)).toContain('    No security-relevant change.');
    expect(renderDiffMarkdown(diff)).toContain('No security-relevant change.');
    expect(diffExitCode(diff, true)).toBe(0);
  });

  it('renders a pull-request comment a bot can update in place', async () => {
    const { app } = repo();
    const md = renderDiffMarkdown(await reportDiffFor(await loadConfig(app), 'main'));
    expect(md.startsWith(`${DIFF_COMMENT_MARKER}\n### Security changes since \`main\`\n`)).toBe(true);
    expect(md).toContain('**16 changes (14 weakening), 4 new errors, 2 new warnings, 1 resolved.**');
    expect(md).toContain('#### Needs review');
    expect(md).toContain('| Access control | role viewer gains orders.refund |  |');
    expect(md).toContain('| Personal data | customers.email: encrypted yes → no | `app/lib/schema.ts` |');
    expect(md).toContain('| error | Exceptions | `EXCEPTION_UNJUSTIFIED` unsafeHtml() trusts raw markup without a // SAFETY: \\<reason\\> comment | `app/page.tsx:2` |');
    expect(md).toContain('<details><summary>Other changes (2)</summary>');
    expect(md).toContain('<details><summary>Resolved (1)</summary>');
  });

  it('writes diff.json and diff.md, cleans up its snapshot, and fails on a bad ref', async () => {
    const { app } = repo();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const config = await loadConfig(app);
    expect(await reportCommand(undefined, config, { diff: 'main' })).toBe(1);
    const dir = join(app, '.pledge', 'report');
    expect(readdirSync(dir).sort()).toEqual(['diff.json', 'diff.md']);
    expect(JSON.parse(readFileSync(join(dir, 'diff.json'), 'utf8')).schema).toBe('pledge-report-diff/v1');
    expect(readdirSync(join(app, '.pledge')).filter((n) => n.startsWith('report-base-'))).toEqual([]);

    expect(await reportCommand(undefined, config, { diff: 'no-such-branch' })).toBe(2);
    expect(await reportCommand(undefined, config, { diff: '--upload-pack=x' })).toBe(2);
  });
});
