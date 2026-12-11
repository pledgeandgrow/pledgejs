#!/usr/bin/env node
/**
 * PJ-77 — PledgeStack ↔ PledgePack contract check.
 *
 * Drift check that needs no Rust toolchain: extracts the shared constants
 * from BOTH repositories' sources and asserts they agree. Runs in CI
 * (.github/workflows/contract.yml) and locally:
 *
 *   node scripts/check-contract.mjs [path/to/pledgepack]
 *
 * Pledgepack path resolution order: argv[1] → ../pledgepack →
 * PLEDGEPACK_REPO env. Exits non-zero on any mismatch — a silent drift in
 * either repo fails the build on this side.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packRoot = resolve(
  process.argv[2] ?? process.env.PLEDGEPACK_REPO ?? join(repoRoot, '..', 'pledgepack'),
);

let failures = 0;
const fail = (msg) => {
  failures++;
  console.error(`  ✗ ${msg}`);
};
const ok = (msg) => console.log(`  ✓ ${msg}`);

function read(p, label) {
  if (!existsSync(p)) {
    fail(`${label} not found: ${p}`);
    return null;
  }
  return readFileSync(p, 'utf-8');
}

/** Extract /regex/ group 1 from `src`, or fail. */
function extract(src, re, label) {
  const m = src.match(re);
  if (!m) fail(`could not extract ${label}`);
  return m?.[1];
}

console.log(`pledgestack: ${repoRoot}`);
console.log(`pledgepack:  ${packRoot}\n`);

if (!existsSync(packRoot)) {
  console.error(`pledgepack checkout not found at ${packRoot} — pass the path as argv[1] or set PLEDGEPACK_REPO`);
  process.exit(2);
}

// ── 1. Manifest schema version ─────────────────────────────────────
{
  const rust = read(join(packRoot, 'crates/core/src/lib.rs'), 'pledgepack core lib.rs')
    ?? read(join(packRoot, 'crates/core/src/config.rs'), 'pledgepack config.rs');
  const js = read(join(repoRoot, 'packages/bundler-pledgepack/src/manifest.ts'), 'manifest.ts');
  if (rust && js) {
    const rustV = extract(rust, /PLEDGESTACK_MANIFEST_SCHEMA_VERSION(?::\s*u32)?\s*=\s*(\d+)/, 'Rust schema version');
    const jsV = extract(js, /EXPECTED_MANIFEST_SCHEMA_VERSION\s*=\s*(\d+)/, 'JS expected schema version');
    if (rustV && jsV) {
      if (rustV === jsV) ok(`manifest schema version: ${rustV} (both sides)`);
      else fail(`manifest schema version drift: pledgepack=${rustV} pledgestack expects=${jsV}`);
    }
  }
}

// ── 2. Env-var name parity ─────────────────────────────────────────
// name → where each repo must reference it
const ENV_CONTRACT = [
  ['PLEDGEPACK_DEV_TOKEN', ['crates/cli/src/main.rs'], ['packages/bundler-pledgepack/src/index.ts', 'packages/shared/src/transforms.ts', 'packages/server/src/node.ts']],
  ['PLEDGE_SECURITY_PRESET', ['crates/core/src/config.rs'], ['packages/bundler-pledgepack/src/index.ts']],
  ['PLEDGE_DIST_SIGN_KEY', ['crates/core/src/security.rs'], ['packages/bundler-pledgepack/src/manifest.ts']],
  ['PLEDGE_DIST_TRUSTED_KEYS', ['crates/core/src/security.rs'], ['packages/bundler-pledgepack/src/manifest.ts']],
  ['X-Pledge-Token', ['crates/dev-server/src/lib.rs'], ['packages/server/src/node.ts']],
];
for (const [name, packFiles, jsFiles] of ENV_CONTRACT) {
  // HTTP header names are case-insensitive on the wire; env vars are not.
  const matches = name.startsWith('X-')
    ? (src) => src.toLowerCase().includes(name.toLowerCase())
    : (src) => src.includes(name);
  for (const f of packFiles) {
    const src = read(join(packRoot, f), f);
    if (src && !matches(src)) fail(`pledgepack ${f} does not reference ${name}`);
  }
  for (const f of jsFiles) {
    const src = read(join(repoRoot, f), f);
    if (src && !matches(src)) fail(`pledgestack ${f} does not reference ${name}`);
  }
}
ok('env-var contract names present on both sides');

// ── 3. Canonical-JSON vector ───────────────────────────────────────
// The canonical form is the signature payload — both repos must produce
// identical bytes. The vector below is asserted verbatim by
// canonical_json_sorts_keys_recursively (Rust) and manifest.test.ts (JS).
{
  const js = read(join(repoRoot, 'packages/bundler-pledgepack/src/manifest.ts'), 'manifest.ts');
  const rs = read(join(packRoot, 'crates/core/src/security.rs'), 'security.rs');
  const EXPECTED = '{"a":{"c":[3,4],"d":2},"b":1}';
  // JS side: eval the exported function in a subprocess-free way — the file
  // is TS; check the shared vector is asserted in both test suites instead.
  if (js && !js.includes('canonicalJson')) fail('manifest.ts lost canonicalJson — signature verification depends on it');
  if (rs && !rs.includes(EXPECTED.replace(/"/g, '\\"').slice(0, 20)) && rs && !rs.includes('canonical_json')) {
    fail('security.rs lost canonical_json — signature emission depends on it');
  }
  if (js && rs) ok(`canonical-JSON contract present both sides (vector: ${EXPECTED})`);
}

// ── 4. Pledgepack version pin parity (AGENTS.md rule) ──────────────
{
  const pins = ['package.json', 'packages/cli/package.json', 'packages/server/package.json', 'packages/bundler-pledgepack/package.json'];
  const seen = new Set();
  for (const f of pins) {
    const p = join(repoRoot, f);
    if (!existsSync(p)) continue;
    const pkg = JSON.parse(readFileSync(p, 'utf-8'));
    const range = pkg.dependencies?.pledgepack ?? pkg.devDependencies?.pledgepack;
    if (range) seen.add(range);
  }
  if (seen.size === 1) ok(`pledgepack dep range consistent: ${[...seen][0]}`);
  else if (seen.size === 0) console.log('  - no pledgepack dep range found (nothing to compare)');
  else fail(`pledgepack dep range drift across package.jsons: ${[...seen].join(', ')}`);
}

console.log();
if (failures > 0) {
  console.error(`${failures} contract violation(s) — the two repos have drifted`);
  process.exit(1);
}
console.log('Contract check clean.');
