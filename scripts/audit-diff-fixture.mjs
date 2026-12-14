#!/usr/bin/env node
/**
 * ROADMAP-2 goal 151: `pledge audit --diff` on a fixture pull request.
 *
 *   node scripts/audit-diff-fixture.mjs [--keep]
 *
 * Builds a throwaway git repository: an app committed on `main` (one
 * justified escape hatch, a `db` capability), then a `pr` branch that adds an
 * unjustified `unsafeHtml()`, widens the capabilities, relaxes the CSP with a
 * reason and turns rate limiting off. Runs the built CLI's
 * `pledge audit --diff main --markdown` there and checks that the comment
 * lists exactly the new findings, that the unchanged ones are not repeated,
 * and that the command exits 1 (unjustified additions). The comment is
 * appended to $GITHUB_STEP_SUMMARY on CI. Needs `pnpm build:packages`.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const BASE_FILES = {
  'pledge.config.ts': 'export default {};\n',
  'app/page.tsx': [
    "import { unsafeHtml } from 'pledgestack/server';",
    '// SAFETY: static banner markup, no user input',
    "export const banner = unsafeHtml('<b>hi</b>', 'static');",
    'export default function Page() { return null; }',
    '',
  ].join('\n'),
  'app/api/items/route.ts': [
    "export const capabilities = ['db'];",
    "export async function GET() { return new Response('[]'); }",
    '',
  ].join('\n'),
};

export const PR_FILES = {
  // Rate limiting turned off without a reason: a config opt-out.
  'pledge.config.ts': 'export default { rateLimit: false };\n',
  'app/page.tsx': [
    "import { unsafeHtml } from 'pledgestack/server';",
    '// SAFETY: static banner markup, no user input',
    "export const banner = unsafeHtml('<b>hi</b>', 'static');",
    'export function Bio({ bio }: { bio: string }) {',
    "  return unsafeHtml(bio, 'profile');",
    '}',
    'export default function Page() { return null; }',
    '',
  ].join('\n'),
  'app/api/items/route.ts': [
    "export const capabilities = ['db', 'net:api.example.com'];",
    "export async function GET() { return new Response('[]'); }",
    '',
  ].join('\n'),
  'app/embed/page.tsx': [
    '// SAFETY: the embed vendor requires inline styles',
    "export const csp = { styleSrc: [\"'unsafe-inline'\"] };",
    'export default function Embed() { return null; }',
    '',
  ].join('\n'),
};

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
}

/** Creates the fixture repository in `dir`; the `pr` branch is checked out. */
export function createFixtureRepo(dir) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'fixture@example.invalid');
  git(dir, 'config', 'user.name', 'audit-diff fixture');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFiles(dir, BASE_FILES);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'pr');
  writeFiles(dir, PR_FILES);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr');
  return dir;
}

/** What the PR comment must say (and must not repeat). */
export const EXPECTED = {
  added: ['unsafeHtml() trusts raw markup', 'granted capabilities: db, net:api.example.com', "relaxed CSP source ('unsafe-inline'/'unsafe-eval')", 'security opt-out: rate limiting (including the action endpoint) is disabled'],
  removed: ['granted capabilities: db'],
  unjustifiedAdded: 3,
};

function main() {
  const cli = join(ROOT, 'packages/cli/dist/bin.js');
  if (!existsSync(cli)) throw new Error('packages/cli/dist/bin.js is missing — run pnpm build:packages first');
  const dir = mkdtempSync(join(tmpdir(), 'pledge-audit-diff-'));
  try {
    createFixtureRepo(dir);
    const out = join(dir, '.pledge-audit-diff.md');
    const r = spawnSync(process.execPath, [cli, 'audit', '--diff', 'main', '--markdown', '--output', out], { cwd: dir, encoding: 'utf8' });
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    const md = readFileSync(out, 'utf8');
    const problems = [];
    if (r.status !== 1) problems.push(`expected exit 1 (unjustified additions), got ${r.status}`);
    for (const text of EXPECTED.added) if (!md.includes(text)) problems.push(`the comment does not list: ${text}`);
    if (!md.includes(`${EXPECTED.added.length} new** (${EXPECTED.unjustifiedAdded} without`)) problems.push('wrong added/unjustified counts');
    if (md.includes("unsafeHtml('<b>hi</b>'") || /static banner markup/.test(md)) problems.push('an unchanged (base) finding is repeated');
    if (!md.includes('1 removed')) problems.push('the replaced capability list is not reported as removed');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
    if (problems.length) {
      console.error(`FAIL audit --diff fixture:\n  ${problems.join('\n  ')}`);
      process.exit(1);
    }
    console.log('OK: pledge audit --diff reports exactly the fixture PR\'s new findings');
  } finally {
    if (process.argv.includes('--keep')) console.log(`kept ${dir}`);
    else rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
