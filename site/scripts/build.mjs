#!/usr/bin/env node
/**
 * Builds the docs site (pnpm site:build):
 *
 * 1. gen-content.mjs turns the repository's Markdown into lib/generated/content.ts;
 *    and public/.well-known/security.txt from SECURITY.md (RFC 9116, expires
 *    a year after the build);
 * 2. `pledge build` prerenders every page (output: 'export', security: 'strict');
 * 3. the pages and public/ files are assembled into site/dist, the directory
 *    a static host serves (`/x` is `x.html`);
 * 4. check-site.mjs checks the result.
 *
 * Uses the workspace's built packages (pnpm build:packages first) and the
 * PledgePack binary the CLI finds (PLEDGEPACK_BINARY, or a sibling checkout).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSite } from './check-site.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(SITE, '.pledge');
const DIST = join(SITE, 'dist');

function step(label, cmd, args, env = {}) {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(cmd, args, { cwd: SITE, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) {
    console.error(`\n✗ docs site: ${label} failed (exit ${r.status ?? r.signal})`);
    process.exit(1);
  }
}

step('content from Markdown', process.execPath, [join(SITE, 'scripts/gen-content.mjs')]);

// security.txt: the reporting address comes from SECURITY.md, never typed twice.
const security = readFileSync(join(SITE, '..', 'SECURITY.md'), 'utf8');
const contact = /## Reporting a vulnerability[\s\S]*?\*\*([^*\s]+@[^*\s]+)\*\*/.exec(security)?.[1];
if (!contact) {
  console.error('✗ docs site: no reporting address under "## Reporting a vulnerability" in SECURITY.md');
  process.exit(1);
}
mkdirSync(join(SITE, 'public', '.well-known'), { recursive: true });
writeFileSync(join(SITE, 'public', '.well-known', 'security.txt'), [
  `Contact: mailto:${contact}`,
  `Expires: ${new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z')}`,
  'Policy: https://github.com/pledgeandgrow/pledgejs/blob/main/SECURITY.md',
  'Preferred-Languages: en',
  '',
].join('\n'));

// The export does not clear its output directory; stale pages would survive.
rmSync(OUT, { recursive: true, force: true });
rmSync(DIST, { recursive: true, force: true });
const require = createRequire(join(SITE, 'package.json'));
const cli = join(dirname(require.resolve('pledgestack/package.json')), 'dist', 'bin.js');
step('pledge build (static export, strict)', process.execPath, [cli, 'build'], { NODE_ENV: 'production' });

console.log('\n▶ assemble site/dist');
mkdirSync(DIST, { recursive: true });
let pages = 0;
const copyPages = (sub) => {
  for (const e of readdirSync(join(OUT, sub), { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) {
      // Build artefacts, not pages: server bundles, client chunks, manifests.
      if (!sub && ['server', 'client', 'public', '__pledge__', 'cache'].includes(e.name)) continue;
      copyPages(rel);
    } else if (e.name.endsWith('.html')) {
      mkdirSync(dirname(join(DIST, rel)), { recursive: true });
      cpSync(join(OUT, rel), join(DIST, rel));
      pages++;
    }
  }
};
copyPages('');
cpSync(join(SITE, 'public'), DIST, { recursive: true });
console.log(`  ✓ ${pages} pages + public/ → site/dist`);

console.log('\n▶ check site/dist');
const { problems, links } = checkSite(DIST);
if (problems.length) {
  console.error(`✗ ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`  ✓ ${pages} pages, ${links} internal links and anchors resolve; no scripts, no inline styles, CSP on every page`);
console.log('\n✓ docs site built: site/dist (preview: pnpm --filter pledgestack-docs-site preview)\n');
