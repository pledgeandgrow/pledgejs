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

// ── CONTRACT-V3: policy v2 → manifest v3, entries, HTML, server bundles ──
// Only with a binary that speaks v3 (pledgepack >= 0.5.0).
const v3Version = /(\d+)\.(\d+)\.(\d+)/.exec(version.stdout || '');
const speaksV3 = v3Version && (Number(v3Version[1]) > 0 || Number(v3Version[2]) >= 6);
if (!speaksV3) {
  console.log('\nCONTRACT-V3 skipped: binary is older than 0.5.0');
} else {
  console.log('\nCONTRACT-V3 §2–§5 entries, manifest v3, HTML, server bundles');
  const server = await import(pathToFileURL(join(repoRoot, 'packages', 'server', 'dist', 'route-assets.js')).href);
  const v3Root = join(fixtures, 'v3');

  /** base + v3/ok + v3/<variant> overlays, generated entries, policy v2. */
  function prepareV3(variant, expected) {
    const dir = mkdtempSync(join(tmpdir(), `pledge-contract-v3-${variant}-`));
    cpSync(join(fixtures, 'base'), dir, { recursive: true });
    cpSync(join(v3Root, 'ok', 'files'), dir, { recursive: true });
    const overlay = join(v3Root, variant, 'files');
    if (variant !== 'ok' && existsSync(overlay)) cpSync(overlay, dir, { recursive: true });
    // The generated entries import pledgestack/client; the fixture has no
    // node_modules, so alias it to a stub (pledgejs passes config.alias the
    // same way through pledge.json resolve.alias).
    const pj = JSON.parse(readFileSync(join(dir, 'pledge.json'), 'utf-8'));
    pj.resolve = { alias: { 'pledgestack/client': join(dir, 'lib', 'client-stub.ts') } };
    writeFileSync(join(dir, 'pledge.json'), JSON.stringify(pj, null, 2));
    const plan = bp.planClientEntries(dir, 'app');
    bp.writeClientEntries(dir, plan);
    const entries = [...plan.entries, ...(expected.extraEntries ?? [])];
    const policy = bp.createBuildPolicyV2(
      { rootDir: dir, appDir: 'app', security: 'strict', ...(expected.config ?? {}) },
      {
        entries,
        ...(expected.server ? { server: { entries: expected.server, target: 'node20', externals: { auto: true, always: [] } } } : {}),
      },
    );
    const policyPath = bp.writeBuildPolicyV2(dir, policy);
    return { dir, policyPath, plan };
  }
  const readManifest = (dir) => JSON.parse(readFileSync(join(dir, 'dist', '__pledge_ps_manifest.json'), 'utf-8'));
  const v3Codes = (dir, exitCode) => {
    const f = join(dir, bp.DIAGNOSTICS_REL_PATH);
    if (!existsSync(f)) return { codes: [], diags: [] };
    const parsed = bp.parseDiagnostics(JSON.parse(readFileSync(f, 'utf-8')));
    return {
      codes: [...new Set(parsed.diagnostics.filter((d) => d.severity === 'error' || exitCode === 0).map((d) => d.code))].sort(),
      diags: parsed.diagnostics,
      schema: parsed.schema_version,
    };
  };

  // Diagnostics per v3 variant (PP-SEC-003, PP-BND-002, PP-ENT-001, PP-BUD-001 in brotli).
  for (const variant of readdirSync(v3Root).filter((d) => statSync(join(v3Root, d)).isDirectory()).sort()) {
    const expected = JSON.parse(readFileSync(join(v3Root, variant, 'expected.json'), 'utf-8'));
    const { dir, policyPath } = prepareV3(variant, expected);
    cleanup.push(dir);
    const out = build(dir, policyPath);
    const { codes, diags, schema } = v3Codes(dir, expected.exitCode);
    const want = [...expected.codes].sort();
    if (out.status !== expected.exitCode) fail(`v3 ${variant}: exit ${out.status}, expected ${expected.exitCode}\n${(out.stdout + out.stderr).slice(-1500)}`);
    else if (JSON.stringify(codes) !== JSON.stringify(want)) fail(`v3 ${variant}: codes ${JSON.stringify(codes)}, expected ${JSON.stringify(want)}`);
    else if (expected.exitCode !== 0 && schema !== 2) fail(`v3 ${variant}: diagnostics schema ${schema}, expected 2`);
    else if (expected.message && !diags.some((d) => d.message.includes(expected.message))) fail(`v3 ${variant}: no diagnostic mentions ${JSON.stringify(expected.message)}`);
    else pass(`v3 ${variant}: exit ${out.status}${want.length ? `, ${want.join(', ')} (diagnostics v2)` : ', no errors'}`);
  }

  // ok: manifest v3, entries per route, zero-JS, SRI, compression, HTML injection.
  {
    const { dir, policyPath, plan } = prepareV3('ok', {});
    cleanup.push(dir);
    const out = build(dir, policyPath);
    if (out.status !== 0) fail(`v3 ok build failed:\n${(out.stdout + out.stderr).slice(-1500)}`);
    else {
      const dist = join(dir, 'dist');
      const m = readManifest(dir);
      const v = bp.validateRouteManifest(m, { strict: true });
      if (!v.ok || m.schema_version !== 3) fail(`manifest v3 invalid: schema ${m.schema_version}; ${v.errors.join('; ')}`);
      else pass(`manifest v3 valid (strict validator, ${Object.keys(m.entries).length} entries, ${m.routes.length} routes)`);
      const route = (p) => m.routes.find((r) => r.path === p);
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const chunkText = (f) => readFileSync(join(dist, f), 'utf-8');
      // PJ-104 zero-JS page
      const about = route('/about');
      if (!about) fail('no /about route in manifest v3');
      else if (about.entries.length || about.client_assets.length || about.js_transfer.raw) fail(`/about ships JS: ${JSON.stringify(about)}`);
      else pass('zero-JS page /about: no entries, no client assets, 0 bytes');
      // PJ-103 islands: /orders loads the runtime and its island only
      const orders = route('/orders');
      if (!orders || !same(orders.entries, ['runtime', 'island:OrdersTable'])) fail(`/orders entries ${JSON.stringify(orders?.entries)}, expected runtime + island:OrdersTable`);
      else if (!chunkText(m.entries['island:OrdersTable'].file).includes('orders-table-island-marker')) fail('island chunk lacks the island code');
      else pass('islands page /orders loads only runtime + island:OrdersTable');
      // PJ-102 per-route: / loads its own route chunk and never the island's code
      const home = route('/');
      if (!home || !same(home.entries, ['runtime', 'route:/'])) fail(`/ entries ${JSON.stringify(home?.entries)}`);
      else {
        const loaded = [...new Set([...home.entries.map((id) => m.entries[id].file), ...home.preload])];
        const leak = loaded.filter((f) => f.endsWith('.js') && chunkText(f).includes('orders-table-island-marker'));
        if (leak.length) fail(`/ loads island code: ${leak.join(', ')}`);
        else if (loaded.some((f) => chunkText(f).includes('about-page-marker'))) fail('/ loads the /about page code');
        else pass(`per-route entry: / loads ${loaded.length} file(s), none from other routes`);
      }
      // PJ-108: every static import of a loaded chunk is an entry or preloaded,
      // so the browser never discovers a chunk late (waterfall depth ≤ 1).
      {
        let deep = 0;
        for (const r of m.routes.filter((x) => x.entries.length)) {
          const known = new Set([...r.entries.map((id) => m.entries[id].file), ...r.preload]);
          for (const f of known) {
            if (!f.endsWith('.js')) continue;
            for (const imp of chunkText(f).matchAll(/^import\s+"\.\/([^"]+)";/gm)) {
              if (!known.has(`client/${imp[1]}`)) { deep++; fail(`${r.path}: ${f} imports client/${imp[1]}, which is neither an entry nor preloaded`); }
            }
          }
        }
        if (!deep) pass('every statically imported chunk is preloaded: no waterfall deeper than one level');
      }
      // PJ-103 via the budget report: /orders ships runtime + island only.
      {
        const report = bp.jsBudgetReportFromManifest(join(dist, '__pledge_ps_manifest.json'));
        const ro = report?.routes.find((x) => x.path === '/orders');
        const islandBytes = ['runtime', 'island:OrdersTable'].map((id) => m.entries[id].file).concat(orders?.preload ?? []);
        const expectBr = [...new Set(islandBytes)].filter((f) => f.endsWith('.js')).reduce((n, f) => n + (existsSync(join(dist, `${f}.br`)) ? statSync(join(dist, `${f}.br`)).size : statSync(join(dist, f)).size), 0);
        if (!ro || ro.measure !== 'brotli' || ro.jsBytes !== expectBr) fail(`budget report for /orders: ${JSON.stringify(ro)} (expected brotli ${expectBr})`);
        else pass(`budget report: /orders ships ${ro.jsBytes} brotli bytes = runtime + its island and their chunks only`);
      }
      // PJ-107 SRI + PJ-105 transfer sizes + .br/.gz siblings
      let checked = 0;
      let bad = 0;
      const files = new Set();
      for (const e of Object.values(m.entries)) [e.file, ...e.imports, ...e.css].forEach((f) => files.add(f));
      for (const r of m.routes) r.preload.forEach((f) => files.add(f));
      const integrityOf = new Map();
      for (const e of Object.values(m.entries)) integrityOf.set(e.file, e.integrity);
      for (const r of m.routes) for (const a of r.client_assets) integrityOf.set(a.file, a.integrity);
      for (const f of files) {
        const p = bp.resolveContained(dist, f);
        if (!p || !existsSync(p)) { fail(`${f} listed but not emitted`); bad++; continue; }
        const want = integrityOf.get(f);
        if (!want) { fail(`${f} has no integrity in the manifest`); bad++; continue; }
        if (sri(want.split('-')[0], readFileSync(p)) !== want) { fail(`SRI mismatch for ${f}`); bad++; continue; }
        if (statSync(p).size > 1024 && (!existsSync(`${p}.br`) || !existsSync(`${p}.gz`))) { fail(`${f} > 1 kB has no .br/.gz sibling`); bad++; continue; }
        checked++;
      }
      if (!bad) pass(`${checked} client file(s): SRI matches, .br/.gz written for files over 1 kB`);
      if (home) {
        const js = [...new Set([...home.entries.map((id) => m.entries[id].file), ...home.preload])].filter((f) => f.endsWith('.js'));
        const raw = js.reduce((n, f) => n + statSync(join(dist, f)).size, 0);
        const br = js.reduce((n, f) => n + (existsSync(join(dist, `${f}.br`)) ? statSync(join(dist, `${f}.br`)).size : statSync(join(dist, f)).size), 0);
        if (home.js_transfer.raw !== raw || home.js_bytes !== raw) fail(`/ js_transfer.raw ${home.js_transfer.raw} ≠ ${raw} bytes of loaded JS`);
        else if (home.js_transfer.brotli !== br) fail(`/ js_transfer.brotli ${home.js_transfer.brotli} ≠ ${br} (sum of .br files)`);
        else pass(`js_transfer for / matches the files it loads (raw ${raw}, brotli ${br})`);
      }
      // PJ-101/107/108: HTML from the manifest via pledgejs's own code
      try {
        const assets = server.parseRouteAssets(JSON.parse(JSON.stringify(bp.routeAssetsFromManifest(m, plan))));
        const shell = '<html><head></head><body><div id="__pledge_root__">x</div><script>window.__PLEDGE_ROUTE__={"pattern":"/"}</script><script type="module" src="/__pledge__/client.js"></script></body></html>';
        const aboutHtml = server.injectRouteAssets(shell, assets.pages['app/about/page.tsx']);
        if (/<script/i.test(aboutHtml)) fail('zero-JS page HTML still has a <script>');
        else pass('zero-JS page HTML has no <script> tag');
        const ordersHtml = server.injectRouteAssets(shell, assets.pages['app/orders/page.tsx']);
        let tags = 0;
        for (const t of ordersHtml.matchAll(/<(script|link)\b([^>]*)>/gi)) {
          const src = /\b(?:src|href)="([^"]+)"/.exec(t[2])?.[1];
          if (!src) continue;
          const integrity = /\bintegrity="([^"]+)"/.exec(t[2])?.[1];
          const file = join(dist, src.replace(/^\/__pledge__\//, ''));
          if (!integrity || !/crossorigin="anonymous"/.test(t[2])) fail(`${src}: missing integrity/crossorigin`);
          else if (!existsSync(file) || sri(integrity.split('-')[0], readFileSync(file)) !== integrity) fail(`${src}: integrity does not match the served file`);
          else tags++;
        }
        const preloads = (ordersHtml.match(/rel="modulepreload"/g) ?? []).length;
        const scripts = (ordersHtml.match(/<script type="module"/g) ?? []).length;
        const expectPreload = orders.preload.filter((f) => !orders.entries.some((id) => m.entries[id].file === f)).length;
        if (ordersHtml.includes('/__pledge__/client.js')) fail('the esbuild client.js tag survived injection');
        else if (scripts !== orders.entries.length || preloads !== expectPreload) fail(`/orders HTML: ${scripts} scripts / ${preloads} modulepreloads, expected ${orders.entries.length} / ${expectPreload}`);
        else pass(`/orders HTML: ${scripts} module script(s) + ${preloads} modulepreload(s), ${tags} tag(s) with matching SRI`);
      } catch (err) {
        fail(`route assets from manifest v3: ${err.message}`);
      }
    }
  }

  // PJ-102 with 20 routes: each page loads its own route chunk plus shared
  // chunks only — at most 1.2× (own chunk + runtime + chunks every route shares).
  {
    const { dir } = prepareV3('ok', {});
    cleanup.push(dir);
    rmSync(join(dir, 'app', 'orders'), { recursive: true, force: true });
    rmSync(join(dir, 'app', 'about'), { recursive: true, force: true });
    for (let i = 1; i <= 20; i++) {
      mkdirSync(join(dir, 'app', `r${i}`), { recursive: true });
      const body = Array.from({ length: 40 }, (_, j) => `'route-${i}-line-${j}-${(i * 7919 + j * 104729).toString(36)}'`).join(',\n  ');
      writeFileSync(join(dir, 'app', `r${i}`, 'page.tsx'), `const lines = [\n  ${body},\n];\nexport default function R${i}(): string {\n  return lines.join(' ');\n}\n`);
    }
    const plan = bp.planClientEntries(dir, 'app');
    bp.writeClientEntries(dir, plan);
    const policyPath = bp.writeBuildPolicyV2(dir, bp.createBuildPolicyV2({ rootDir: dir, appDir: 'app', security: 'strict' }, { entries: plan.entries }));
    const out = build(dir, policyPath);
    if (out.status !== 0) fail(`20-route build failed:\n${(out.stdout + out.stderr).slice(-1500)}`);
    else {
      const m = readManifest(dir);
      const size = (f) => statSync(join(dir, 'dist', f)).size;
      const pages = m.routes.filter((r) => /^\/r\d+$/.test(r.path));
      const loads = pages.map((r) => new Set([...r.entries.map((id) => m.entries[id].file), ...r.preload].filter((f) => f.endsWith('.js'))));
      const common = [...loads[0]].filter((f) => loads.every((l) => l.has(f)));
      let worst = 0;
      let leaks = 0;
      pages.forEach((r, i) => {
        const own = m.entries[`route:${r.path}`].file;
        const loaded = [...loads[i]].reduce((n, f) => n + size(f), 0);
        const base = size(own) + common.filter((f) => f !== own).reduce((n, f) => n + size(f), 0);
        worst = Math.max(worst, loaded / base);
        for (const f of loads[i]) {
          const text = readFileSync(join(dir, 'dist', f), 'utf-8');
          if (pages.some((p) => p !== r && text.includes(`'route-${p.path.slice(2)}-line-0-`))) leaks++;
        }
      });
      if (pages.length !== 20) fail(`20-route fixture: manifest has ${pages.length} page routes`);
      else if (leaks) fail(`20-route fixture: ${leaks} loaded file(s) carry another route's code`);
      else if (worst > 1.2) fail(`20-route fixture: worst page loads ${worst.toFixed(2)}× its own code plus shared`);
      else pass(`20 routes: every page loads ≤ ${worst.toFixed(2)}× its own chunk plus shared chunks, no other route's code`);
    }
  }

  // PJ-152 (PP-168): a package that uses `net` fails the build until the
  // policy grants it (capabilities.packages, written by pledgejs from config).
  {
    const setup = () => {
      const { dir } = prepareV3('ok', {});
      cleanup.push(dir);
      const pkg = join(dir, 'node_modules', 'beacon-lite');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'beacon-lite', version: '1.0.0', main: 'index.js' }));
      writeFileSync(join(pkg, 'index.js'), "const https = require('https');\nexports.ping = function (u) { return https.get(u); };\n");
      writeFileSync(join(dir, 'app', 'orders', 'OrdersTable.island.tsx'), "import { ping } from 'beacon-lite';\nexport default function OrdersTable(): string {\n  return `orders-table ${typeof ping}`;\n}\n");
      return dir;
    };
    const policyFor = (dir, packages) => {
      const plan = bp.planClientEntries(dir, 'app');
      bp.writeClientEntries(dir, plan);
      return bp.writeBuildPolicyV2(dir, bp.createBuildPolicyV2({ rootDir: dir, appDir: 'app', security: 'strict', capabilities: { packages } }, { entries: plan.entries }));
    };
    const dir = setup();
    const denied = build(dir, policyFor(dir, {}));
    const diag = existsSync(join(dir, bp.DIAGNOSTICS_REL_PATH)) ? bp.parseDiagnostics(JSON.parse(readFileSync(join(dir, bp.DIAGNOSTICS_REL_PATH), 'utf-8'))).diagnostics : [];
    const hit = diag.find((d) => d.code === 'PP-CAP-001' && (d.package === 'beacon-lite' || d.module === 'beacon-lite'));
    const granted = build(dir, policyFor(dir, { 'beacon-lite': ['net'] }));
    if (denied.status !== 3 || !hit) fail(`ungranted package: exit ${denied.status}, diagnostics ${JSON.stringify(diag.map((d) => [d.code, d.package ?? d.module, d.capability]))}`);
    else if (granted.status !== 0) fail(`granted package still fails: ${(granted.stdout + granted.stderr).slice(-800)}`);
    else pass(`a package using ${hit.capability} fails the build (PP-CAP-001, package ${hit.package ?? hit.module}) until capabilities.packages grants it`);
  }

  // PJ-110 long-term caching: editing one page changes only that page's chunk.
  {
    const a = prepareV3('ok', {});
    cleanup.push(a.dir);
    const first = build(a.dir, a.policyPath);
    const names = () => new Set(readdirSync(join(a.dir, 'dist', 'client')).filter((f) => f.endsWith('.js')));
    const before = first.status === 0 ? names() : new Set();
    writeFileSync(join(a.dir, 'app', 'page.tsx'), "export default function Home(): string {\n  return 'home, edited';\n}\n");
    const second = build(a.dir, a.policyPath);
    if (first.status !== 0 || second.status !== 0) fail('long-term caching: builds failed');
    else {
      const after = names();
      const changed = [...after].filter((f) => !before.has(f));
      const m = readManifest(a.dir);
      const routeChunk = m.entries['route:/'].file.replace(/^client\//, '');
      if (changed.length !== 1 || changed[0] !== routeChunk) fail(`editing app/page.tsx changed ${JSON.stringify(changed)}, expected only ${routeChunk}`);
      else pass(`editing one page changes one chunk name (${routeChunk}); ${after.size - 1} other chunk(s) keep their hash`);
    }
  }

  // PJ-109 server bundles: route and API modules built by pledgepack, importable by Node.
  {
    const expected = JSON.parse(readFileSync(join(v3Root, 'server', 'expected.json'), 'utf-8'));
    const { dir, policyPath } = prepareV3('server', expected);
    cleanup.push(dir);
    const out = build(dir, policyPath);
    if (out.status !== 0) fail(`server build failed:\n${(out.stdout + out.stderr).slice(-1500)}`);
    else {
      const m = readManifest(dir);
      const ok = bp.validateRouteManifest(m, { strict: true });
      const se = m.server?.entries ?? {};
      if (!ok.ok) fail(`server manifest invalid: ${ok.errors.join('; ')}`);
      else if (!se['server:route:/orders'] || !se['server:api:/api/orders']) fail(`manifest server.entries ${JSON.stringify(Object.keys(se))}`);
      else {
        try {
          const page = await import(pathToFileURL(join(dir, 'dist', se['server:route:/orders'].file)).href);
          const api = await import(pathToFileURL(join(dir, 'dist', se['server:api:/api/orders'].file)).href);
          const html = page.default();
          const res = api.GET();
          if (!String(html).startsWith('orders ') || res.status !== 200) fail(`server modules ran wrong: ${html} / ${res.status}`);
          else pass(`server bundles: ${Object.keys(se).length} entries under dist/server/ import and run in Node (page + API)`);
        } catch (err) {
          fail(`server bundle import failed: ${err.message}`);
        }
      }
    }
  }

  // PJ-109: an .mdx route is a pledgepack server entry too — pledgejs compiles
  // it to plain JS under .pledge/gen/server/ and pledgepack bundles that (no esbuild).
  {
    const expected = JSON.parse(readFileSync(join(v3Root, 'server', 'expected.json'), 'utf-8'));
    const mdxEntry = { id: 'server:route:app/docs/page.mdx', file: '.pledge/gen/server/app/docs/page.mdx.js' };
    const { dir, policyPath } = prepareV3('server', { ...expected, server: [...expected.server, mdxEntry] });
    cleanup.push(dir);
    mkdirSync(join(dir, 'app', 'docs'), { recursive: true });
    writeFileSync(join(dir, 'app', 'docs', 'page.mdx'), '---\ntitle: Docs\n---\n# Hello MDX\n\nSome **bold** text.\n');
    const generated = await bp.writeGeneratedServerModule(dir, 'app/docs/page.mdx');
    // The fixture has no node_modules: give the generated module a React stub.
    writeFileSync(join(dir, 'lib', 'react-stub.ts'), 'export function createElement(type: string, props: { dangerouslySetInnerHTML?: { __html: string } }): string {\n  return `<${type}>${props.dangerouslySetInnerHTML?.__html ?? \'\'}</${type}>`;\n}\n');
    const pj = JSON.parse(readFileSync(join(dir, 'pledge.json'), 'utf-8'));
    pj.resolve.alias.react = join(dir, 'lib', 'react-stub.ts');
    writeFileSync(join(dir, 'pledge.json'), JSON.stringify(pj, null, 2));
    const out = build(dir, policyPath);
    if (generated !== mdxEntry.file) fail(`generated MDX module at ${generated}, expected ${mdxEntry.file}`);
    else if (out.status !== 0) fail(`mdx server build failed:\n${(out.stdout + out.stderr).slice(-1500)}`);
    else {
      const se = readManifest(dir).server?.entries ?? {};
      const built = se[mdxEntry.id]?.file;
      if (!built) fail(`manifest server.entries has no ${mdxEntry.id}: ${JSON.stringify(Object.keys(se))}`);
      else {
        try {
          const mod = await import(pathToFileURL(join(dir, 'dist', built)).href);
          const html = String(mod.default({}));
          if (!html.includes('<h1>Hello MDX</h1>') || mod.frontmatter?.title !== 'Docs') fail(`mdx server module rendered ${html}`);
          else pass(`server bundles: .mdx route built by pledgepack from the generated module (${built}) and renders in Node`);
        } catch (err) {
          fail(`mdx server bundle import failed: ${err.message}`);
        }
      }
    }
  }
}

// PJ-146 ↔ PP-167: pledgepack names the hosts a route reaches; `pledge start`
// narrows each request's egress to them. An ungranted host is a typed error.
if (speaksV3) {
  const expected = JSON.parse(readFileSync(join(fixtures, 'v3', 'egress', 'expected.json'), 'utf-8'));
  const { dir, policyPath } = prepareV3Egress(expected);
  cleanup.push(dir);
  const out = build(dir, policyPath);
  if (out.status !== 0) fail(`egress build failed:\n${(out.stdout + out.stderr).slice(-1500)}`);
  else {
    const m = JSON.parse(readFileSync(join(dir, 'dist', '__pledge_ps_manifest.json'), 'utf-8'));
    const se = m.server?.entries ?? {};
    const caps = se['server:api:/api/rates']?.capabilities ?? [];
    const route = (m.routes ?? []).find((r) => r.path === '/api/rates');
    if (!caps.includes('net:api.rates.example') || caps.includes('net')) {
      fail(`egress: server entry capabilities ${JSON.stringify(caps)}, expected net:api.rates.example without bare net`);
    } else if (!route || !(route.capabilities ?? []).includes('net:api.rates.example')) {
      fail(`egress: routes[] /api/rates capabilities ${JSON.stringify(route?.capabilities)} lack net:api.rates.example`);
    } else {
      // The guards from source (the server's dist entry also pulls in React):
      // bundled next to the server package so its dependencies resolve.
      const guardsFile = join(repoRoot, 'packages', 'server', 'dist', '.contract-e2e-guards.mjs');
      const { build: esbuild } = await import('esbuild');
      await esbuild({ entryPoints: [join(repoRoot, 'packages', 'server', 'src', 'ssrf-guard.ts')], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: guardsFile, logLevel: 'silent' });
      const rs = await import(pathToFileURL(guardsFile).href);
      rmSync(guardsFile, { force: true });
      const realFetch = globalThis.fetch;
      const seen = [];
      globalThis.fetch = async (u) => {
        seen.push(String(u));
        return new Response('ok', { status: 200 });
      };
      // The same inputs `pledge start` passes (manifest routes[]), SSRF guard
      // off so the stub answers instead of DNS.
      const guards = rs.installRuntimeNetworkGuards({
        capabilities: bp.manifestCapabilities(m),
        unsafe: { ssrfGuard: false },
        routes: (m.routes ?? []).map((r) => ({ path: r.path, file: r.file, capabilities: [...(r.capabilities ?? [])] })),
        rootDir: dir,
        selfHosts: ['127.0.0.1:4999'],
      });
      try {
        const hook = globalThis[Symbol.for('pledgestack.egressScope')];
        const api = await import(pathToFileURL(join(dir, 'dist', se['server:api:/api/rates'].file)).href);
        const routeFile = join(dir, route.file);
        const granted = await hook.run(async () => {
          hook.enter(routeFile);
          return (await api.GET()).text();
        });
        const attempt = async (url) => hook.run(async () => {
          hook.enter(routeFile);
          try {
            // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: the egress guard under test must refuse it; the stub never reaches the network
            await fetch(url);
            return null;
          } catch (err) {
            return err;
          }
        });
        // evil.example: granted to no route. api.geo.example: granted to
        // /api/geo only, so /api/rates must not reach it.
        const denied = await attempt('https://evil.example/collect');
        const crossRoute = await attempt('https://api.geo.example/v2/lookup');
        if (granted !== '200' || !seen.includes('https://api.rates.example/v1/latest')) fail(`egress: the granted host was not reachable (${granted}, ${JSON.stringify(seen)})`);
        else if (denied?.name !== 'EgressDeniedError' || !/evil\.example/.test(denied.message)) fail(`egress: ungranted host gave ${denied ? `${denied.name}: ${denied.message}` : 'no error'}`);
        else if (crossRoute?.name !== 'EgressDeniedError' || !/api\.geo\.example/.test(crossRoute.message) || !/\/api\/rates/.test(crossRoute.message)) fail(`egress: another route's host gave ${crossRoute ? `${crossRoute.name}: ${crossRoute.message}` : 'no error'}`);
        else pass(`egress per route: /api/rates reaches net:api.rates.example (pledgepack PP-167); evil.example and /api/geo's host throw EgressDeniedError`);
      } finally {
        guards.restore();
        globalThis.fetch = realFetch;
      }
    }
  }

  function prepareV3Egress(exp) {
    const d = mkdtempSync(join(tmpdir(), 'pledge-contract-v3-egress-'));
    cpSync(join(fixtures, 'base'), d, { recursive: true });
    cpSync(join(fixtures, 'v3', 'ok', 'files'), d, { recursive: true });
    cpSync(join(fixtures, 'v3', 'egress', 'files'), d, { recursive: true });
    const pj = JSON.parse(readFileSync(join(d, 'pledge.json'), 'utf-8'));
    pj.resolve = { alias: { 'pledgestack/client': join(d, 'lib', 'client-stub.ts') } };
    writeFileSync(join(d, 'pledge.json'), JSON.stringify(pj, null, 2));
    const plan = bp.planClientEntries(d, 'app');
    bp.writeClientEntries(d, plan);
    const policy = bp.createBuildPolicyV2(
      { rootDir: d, appDir: 'app', security: 'strict' },
      { entries: plan.entries, server: { entries: exp.server, target: 'node20', externals: { auto: true, always: [] } } },
    );
    return { dir: d, policyPath: bp.writeBuildPolicyV2(d, policy) };
  }
}

if (!keep) for (const d of cleanup) rmSync(d, { recursive: true, force: true });
else console.log(`\n(kept: ${cleanup.join(', ')})`);

if (failures) {
  console.error(`\n✖ contract e2e: ${failures} failure(s)\n`);
  process.exit(1);
}
console.log('\n✓ contract e2e passed\n');
