#!/usr/bin/env node
/**
 * CONTRACT §9 — cross-repo verification, owned by pledgejs (ROADMAP goal 91).
 *
 * Builds every variant in fixtures/contract-app/ with the real pledgepack
 * binary, using the build policy that pledgejs itself writes
 * (pledgestack-bundler-pledgepack's createBuildPolicy/writeBuildPolicy):
 *
 *   - asserts each variant's exit code and diagnostic codes (§4);
 *   - validates the `ok` manifest v2 with pledgejs's strict validator,
 *     including its Ed25519 signature (§5);
 *   - checks that SRI hashes match the emitted files and that the CSP
 *     hashes match the emitted inline styles/scripts (§5–§6);
 *   - builds `ok` twice in different directories and runs
 *     `verify-dist --against` (the primitive `pledge verify` calls), then
 *     proves a tampered tree is rejected (§7).
 *
 * Binary: $PLEDGEPACK_BINARY, else ../pledgepack/target/release/pledge[.exe].
 * Without a binary the script prints SKIPPED and exits 0, unless
 * --require-binary (CI) is passed, in which case it exits 2.
 *
 * Requires `pnpm build:packages` (imports bundler-pledgepack's dist).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = join(repoRoot, 'fixtures', 'contract-app');
const exe = process.platform === 'win32' ? 'pledge.exe' : 'pledge';
const binary = process.env.PLEDGEPACK_BINARY || join(repoRoot, '..', 'pledgepack', 'target', 'release', exe);
const requireBinary = process.argv.includes('--require-binary');
const keep = process.argv.includes('--keep');

if (!existsSync(binary)) {
  const msg = `pledgepack binary not found at ${binary} (set PLEDGEPACK_BINARY)`;
  if (requireBinary) {
    console.error(`✖ ${msg}`);
    process.exit(2);
  }
  console.log(`SKIPPED contract e2e: ${msg}`);
  process.exit(0);
}

const distEntry = join(repoRoot, 'packages', 'bundler-pledgepack', 'dist', 'index.js');
if (!existsSync(distEntry)) {
  console.error('✖ packages/bundler-pledgepack/dist missing — run `pnpm build:packages` first');
  process.exit(2);
}
const bp = await import(pathToFileURL(distEntry).href);

let failures = 0;
const fail = (msg) => {
  failures++;
  console.error(`  ✖ ${msg}`);
};
const pass = (msg) => console.log(`  ✓ ${msg}`);

const version = spawnSync(binary, ['--version'], { encoding: 'utf-8' });
console.log(`\nContract e2e against ${binary}\n  ${(version.stdout || version.stderr || '').trim()}\n`);

/** Copies base + a variant's overlay into a fresh temp dir and writes the policy. */
function prepare(variant, expected) {
  const dir = mkdtempSync(join(tmpdir(), `pledge-contract-${variant}-`));
  cpSync(join(fixtures, 'base'), dir, { recursive: true });
  const overlay = join(fixtures, 'variants', variant, 'files');
  if (existsSync(overlay)) cpSync(overlay, dir, { recursive: true });
  let policyPath;
  if (expected.rawPolicy) {
    mkdirSync(join(dir, '.pledge'), { recursive: true });
    policyPath = join(dir, bp.BUILD_POLICY_REL_PATH);
    writeFileSync(policyPath, JSON.stringify(expected.rawPolicy, null, 2));
  } else {
    const policy = bp.createBuildPolicy({ rootDir: dir, appDir: 'app', security: 'strict', ...(expected.config ?? {}) });
    policyPath = bp.writeBuildPolicy(dir, policy);
  }
  return { dir, policyPath };
}

function build(dir, policyPath, env = {}) {
  return spawnSync(binary, [...bp.contractArgs(policyPath), 'build'], {
    cwd: dir,
    encoding: 'utf-8',
    env: { ...process.env, NO_COLOR: '1', SOURCE_DATE_EPOCH: '1700000000', ...env },
  });
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function sri(alg, bytes) {
  return `${alg}-${createHash(alg).update(bytes).digest('base64')}`;
}

const cleanup = [];
const variants = readdirSync(join(fixtures, 'variants')).sort();

// ── §4: every variant's exit code and diagnostic codes ───────────────────
console.log('§4 diagnostics per variant');
for (const variant of variants) {
  const expected = JSON.parse(readFileSync(join(fixtures, 'variants', variant, 'expected.json'), 'utf-8'));
  const { dir, policyPath } = prepare(variant, expected);
  cleanup.push(dir);
  const out = build(dir, policyPath);
  const diagFile = join(dir, bp.DIAGNOSTICS_REL_PATH);
  let codes = [];
  if (existsSync(diagFile)) {
    try {
      const parsed = bp.parseDiagnostics(JSON.parse(readFileSync(diagFile, 'utf-8')));
      codes = [...new Set(parsed.diagnostics.filter((d) => d.severity === 'error' || expected.exitCode === 0).map((d) => d.code))].sort();
    } catch (err) {
      fail(`${variant}: diagnostics file does not parse: ${err.message}`);
    }
  } else if (expected.exitCode !== 0) {
    fail(`${variant}: no ${bp.DIAGNOSTICS_REL_PATH} written`);
  }
  const want = [...expected.codes].sort();
  if (out.status !== expected.exitCode) {
    fail(`${variant}: exit ${out.status}, expected ${expected.exitCode}\n${(out.stdout + out.stderr).slice(-1500)}`);
  } else if (JSON.stringify(codes) !== JSON.stringify(want)) {
    fail(`${variant}: codes ${JSON.stringify(codes)}, expected ${JSON.stringify(want)}`);
  } else {
    pass(`${variant}: exit ${out.status}${want.length ? `, ${want.join(', ')}` : ', no errors'}`);
  }
}

// ── §5–§6: manifest v2, signature, SRI and CSP hashes on `ok` ─────────────
console.log('\n§5–§6 manifest v2, signature, SRI, CSP hashes');
{
  const expected = JSON.parse(readFileSync(join(fixtures, 'variants', 'ok', 'expected.json'), 'utf-8'));
  const { dir, policyPath } = prepare('ok', expected);
  cleanup.push(dir);
  const out = build(dir, policyPath, { PLEDGE_DIST_SIGN_KEY: 'contract-e2e-test-seed' });
  if (out.status !== 0) fail(`signed ok build failed: ${(out.stdout + out.stderr).slice(-1500)}`);
  const dist = join(dir, 'dist');
  const manifestPath = join(dist, '__pledge_ps_manifest.json');
  if (!existsSync(manifestPath)) {
    fail('no __pledge_ps_manifest.json in dist');
  } else {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    const v = bp.validateRouteManifest(manifest, { strict: true });
    if (!v.ok) fail(`manifest v2 invalid: ${v.errors.join('; ')}`);
    else pass(`manifest v2 valid (schema ${manifest.schema_version}, pledgepack ${manifest.pledgepack_version}, ${manifest.routes.length} routes)`);

    if (typeof manifest.signature !== 'string') {
      fail('manifest is not signed although PLEDGE_DIST_SIGN_KEY was set');
    } else {
      const prev = process.env[bp.MANIFEST_TRUSTED_KEYS_ENV];
      process.env[bp.MANIFEST_TRUSTED_KEYS_ENV] = manifest.public_key;
      const trusted = bp.validateRouteManifest(manifest, { strict: true });
      const tampered = structuredClone(manifest);
      tampered.routes[0].capabilities = ['net'];
      const bad = bp.validateRouteManifest(tampered, { strict: true });
      if (prev === undefined) delete process.env[bp.MANIFEST_TRUSTED_KEYS_ENV];
      else process.env[bp.MANIFEST_TRUSTED_KEYS_ENV] = prev;
      if (!trusted.ok) fail(`signature does not verify under the trusted key: ${trusted.errors.join('; ')}`);
      else if (bad.ok) fail('a tampered manifest still verifies');
      else pass('Ed25519 signature verifies; a tampered route table is rejected');
    }

    const orders = manifest.routes.find((r) => r.path === '/orders');
    if (!orders) fail('manifest has no /orders route');
    else if (orders.capabilities.some((c) => c !== 'db')) fail(`/orders capabilities ${JSON.stringify(orders.capabilities)} exceed its grant ['db']`);
    else pass(`/orders capabilities ${JSON.stringify(orders.capabilities)} within its grant`);

    let assets = 0;
    for (const route of manifest.routes) {
      for (const a of route.client_assets) {
        const file = bp.resolveContained(dist, a.file);
        if (!file || !existsSync(file)) { fail(`asset ${a.file} missing or escapes dist`); continue; }
        const bytes = readFileSync(file);
        const alg = a.integrity.split('-')[0];
        if (sri(alg, bytes) !== a.integrity) fail(`SRI mismatch for ${a.file}`);
        else if (bytes.length !== a.bytes) fail(`byte count mismatch for ${a.file}`);
        else assets++;
      }
    }
    if (assets > 0) pass(`${assets} client asset(s): SRI and byte counts match the emitted files`);
    else fail('no client assets to check');

    const html = walk(dist).filter((f) => f.endsWith('.html'));
    let tags = 0;
    const styleHashes = new Set();
    const scriptHashes = new Set();
    for (const f of html) {
      const text = readFileSync(f, 'utf-8');
      for (const m of text.matchAll(/<(script|link)\b([^>]*)>/gi)) {
        const attrs = m[2];
        const src = /\b(?:src|href)="([^"]+)"/.exec(attrs)?.[1];
        const integrity = /\bintegrity="([^"]+)"/.exec(attrs)?.[1];
        if (!src || /^(https?:)?\/\//.test(src)) continue;
        if (m[1].toLowerCase() === 'link' && !/rel="?stylesheet/.test(attrs)) continue;
        if (!integrity) { fail(`${relative(dist, f)}: <${m[1]} ${src}> has no integrity`); continue; }
        if (!/\bcrossorigin=/.test(attrs)) fail(`${relative(dist, f)}: <${m[1]} ${src}> has no crossorigin`);
        const target = bp.resolveContained(dist, src.replace(/^\//, '').split('?')[0]);
        if (!target || !existsSync(target)) { fail(`${src} referenced but not emitted`); continue; }
        if (sri(integrity.split('-')[0], readFileSync(target)) !== integrity) fail(`${src}: integrity attribute does not match the file`);
        else tags++;
      }
      for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) styleHashes.add(sri('sha256', Buffer.from(m[1])));
      for (const m of text.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) scriptHashes.add(sri('sha256', Buffer.from(m[1])));
    }
    if (tags > 0) pass(`${tags} <script>/<link> tag(s) carry matching integrity + crossorigin`);
    const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    if (!same(styleHashes, manifest.csp.style_hashes)) fail(`csp.style_hashes ${JSON.stringify(manifest.csp.style_hashes)} ≠ inline styles ${JSON.stringify([...styleHashes])}`);
    else if (!same(scriptHashes, manifest.csp.script_hashes)) fail(`csp.script_hashes ${JSON.stringify(manifest.csp.script_hashes)} ≠ inline scripts ${JSON.stringify([...scriptHashes])}`);
    else pass(`CSP hashes match the emitted inline blocks (${styleHashes.size} style, ${scriptHashes.size} script)`);
    const csp = bp.manifestCspSources(manifest);
    if (csp.styleHashes.some((h) => !/^'sha(256|384|512)-/.test(h))) fail('manifestCspSources produced a malformed source');
  }
}

// ── §7: reproducible builds + verify-dist --against ──────────────────────
console.log('\n§7 reproducible build and verify');
{
  const expected = JSON.parse(readFileSync(join(fixtures, 'variants', 'ok', 'expected.json'), 'utf-8'));
  const a = prepare('ok', expected);
  const b = prepare('ok', expected);
  cleanup.push(a.dir, b.dir);
  const oa = build(a.dir, a.policyPath);
  const ob = build(b.dir, b.policyPath);
  if (oa.status !== 0 || ob.status !== 0) {
    fail('ok did not build twice');
  } else {
    const da = join(a.dir, 'dist');
    const db = join(b.dir, 'dist');
    const same = spawnSync(binary, ['verify-dist', da, '--against', db], { encoding: 'utf-8' });
    if (same.status === 0) pass('two builds in different directories are byte-identical (verify-dist exit 0)');
    else fail(`verify-dist reported differences:\n${(same.stdout + same.stderr).slice(-1500)}`);
    writeFileSync(join(db, 'index.html'), 'tampered');
    const diff = spawnSync(binary, ['verify-dist', da, '--against', db], { encoding: 'utf-8' });
    if (diff.status === 1 && (diff.stdout + diff.stderr).includes('index.html')) pass('a tampered tree is rejected (exit 1, file listed)');
    else fail(`tampered tree: verify-dist exit ${diff.status}`);
  }
}

if (!keep) for (const d of cleanup) rmSync(d, { recursive: true, force: true });
else console.log(`\n(kept: ${cleanup.join(', ')})`);

if (failures) {
  console.error(`\n✖ contract e2e: ${failures} failure(s)\n`);
  process.exit(1);
}
console.log('\n✓ contract e2e passed\n');
