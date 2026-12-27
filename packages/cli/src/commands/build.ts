import { mkdir, writeFile, copyFile, readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { PledgeConfig } from 'pledgestack-shared';
import { PluginRunner } from 'pledgestack-shared';
import { resolveBundlerAdapter } from '../bundler-resolver';
import { scanAppDir, resolveRoutes, generateStaticPages, generateStaticExport, renderSSR, withoutRequest, RequestDataError, writeRouteTypes, detectRouteConflicts, formatRouteConflicts } from 'pledgestack-core';
import { createModuleLoader, loadEnv, reportProductionPosture, computeAssetIntegrity, tryServeOgImage, fingerprintPledgeAssets, writeImageVersions } from 'pledgestack-server';
import { processTailwind, ensureTailwindConfig } from '../tailwind';
import { precompileStyles } from '../styles';
import { assertEnv, isPlaceholderSecurityTxt, setImageVersions, setPledgeAssetManifest, externalOriginKind, findExternalOrigins, type ExternalOriginRef } from 'pledgestack-shared';

/**
 * Builds the project for production.
 *
 * 1. Runs the configured bundler (PledgePack by default, or Vite/Rollup/Turbopack/Rsbuild/Webpack)
 *    to produce optimized JS output with transforms, tree shaking, and code splitting.
 * 2. Scans routes and loads bundled modules (from .pledge/ output).
 * 3. Generates static pages (SSG) using the pre-bundled modules.
 * 4. Copies public assets.
 */
const BROKEN_MODULE = new Set(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_IMPORT_NOT_DEFINED', 'ERR_UNSUPPORTED_DIR_IMPORT', 'ERR_UNKNOWN_FILE_EXTENSION']);

/**
 * True when a module can never load, wherever it runs. An error thrown by the
 * module's own code is not: it may only miss a variable the server will have.
 */
export function isBrokenModule(err: unknown): boolean {
  return err instanceof Error && (err.name === 'SyntaxError' || BROKEN_MODULE.has((err as { code?: string }).code ?? '') || /^(?:Production m|M)odule not found:/.test(err.message));
}

export async function buildCommand(): Promise<void> {
  const { loadConfig } = await import('../config-loader');
  let config: PledgeConfig;
  try {
    config = await loadConfig();
  } catch (err) {
    console.error('\n  ✖ Failed to load configuration:\n');
    console.error(`    ${err}\n`);
    process.exit(1);
  }

  // Before any work: these reads throw on every request of a strict app.
  const { findStrictRawInput, strictRawInputMessage } = await import('./strict-input');
  const rawInput = findStrictRawInput(config);
  if (rawInput.length > 0) {
    console.error(strictRawInputMessage(rawInput));
    process.exit(1);
  }

  loadEnv(config.rootDir, 'production');

  // CONTRACT §7: reproducible output. Timestamps come from SOURCE_DATE_EPOCH;
  // default it to the last commit time so two builds of one commit match.
  const { ensureSourceDateEpoch } = await import('./verify');
  ensureSourceDateEpoch(config.rootDir);

  // Fail-loud on production-unsafe config (disabled CSRF/headers, wildcard
  // CORS with credentials, …). Warnings only — never blocks the build.
  reportProductionPosture(config);

  // The PLEDGE_PUBLIC_ gate controls which vars reach the client bundle —
  // it does not inspect their contents. A public var holding a live
  // credential is a leak regardless of the prefix, so warn on values that
  // match known secret patterns.
  try {
    const { getPublicEnv, matchSecretPatterns } = await import('pledgestack-server');
    for (const [key, value] of Object.entries(getPublicEnv())) {
      const matches = matchSecretPatterns(value);
      if (matches.length > 0) {
        console.warn(
          `  ⚠ PLEDGE_PUBLIC_${key} looks like a secret (${matches.map((m) => m.type).join(', ')}) — ` +
            `it will be embedded in the client bundle and visible to every visitor.`,
        );
      }
    }
  } catch {
    // Best-effort warning — never block the build on it.
  }

  // Validate required env vars before building — fail fast with a clear error
  // instead of crashing mid-build when a missing DATABASE_URL is first accessed (#49).
  if (config.envSchema) {
    try {
      assertEnv(config.envSchema);
    } catch (err) {
      console.error('\n  ✖ Environment validation failed:\n');
      console.error(`    ${err}\n`);
      process.exit(1);
    }
  }

  console.log('\n  PledgeJS — Building for production...\n');

  // Bundler policy (1.0 contract): PledgePack is the production bundler.
  // Enforced before plugin hooks so a rejected build never runs user code.
  const bundlerName = config.bundler ?? 'pledgepack';
  assertProductionBundler(bundlerName, process.env, config.security);

  // Run plugin buildStart hooks
  const pluginRunner = new PluginRunner(config.plugins ?? []);
  await pluginRunner.runBuildStart(config);

  // Tailwind stylesheets, compiled before the bundler reads them.
  const styles = await precompileStyles(config);
  if (styles.length > 0) console.log(`  ✓ Tailwind: ${styles.join(', ')}`);

  // 1. Run the configured bundler
  console.log(`  → Running ${bundlerName} bundler...`);
  const adapter = await resolveBundlerAdapter(bundlerName);
  const result = await adapter.build(config);
  if (!result.success) {
    console.error(`  ✗ ${bundlerName} build failed: ${result.error}`);
    if (result.diagnostics) console.error(`\n${result.diagnostics.rendered}\n`);
    // CONTRACT §4: policy violations keep pledgepack's exit code 3.
    process.exit(result.diagnostics?.exitCode ?? 1);
  }
  if (result.diagnostics?.items.length) console.warn(`\n${result.diagnostics.rendered}\n`);
  console.log(`  ✓ Bundle complete (${result.durationMs}ms)\n`);

  // 2. Scan routes
  const appDir = join(config.rootDir, config.appDir);
  const files = await scanAppDir(appDir);
  const routes = resolveRoutes(files, config);

  console.log(`  Found ${routes.length} routes`);

  // #234: Check for route conflicts
  const conflicts = detectRouteConflicts(routes);
  if (conflicts.length > 0) {
    console.warn(formatRouteConflicts(conflicts));
  }

  if (!config.siteUrl) {
    console.warn('  ⚠ siteUrl is not set in pledge.config.ts: there is no sitemap or feed, and social images and canonical links have relative addresses that crawlers ignore.');
  }

  // #221: Generate route types
  await writeRouteTypes(config);
  console.log('  ✓ Generated route types');

  // 3. Create output directory
  const outDir = join(config.rootDir, config.outDir);
  await mkdir(outDir, { recursive: true });

  // 4. Other bundlers have no per-page CSS: their pages load client.css.
  if (config.tailwind && bundlerName !== 'pledgepack') {
    await ensureTailwindConfig(config.rootDir);
    await processTailwind({ config });
  }

  // 4b. Fingerprint framework client assets — emit content-hashed copies of
  // client.js / client.css / rsc-client.js plus __pledge__/asset-manifest.json
  // so rendered HTML references immutable URLs a CDN can cache forever. Must
  // run after the bundler (client.js) and Tailwind (client.css) output exist,
  // and before SSG/SSR renders pages that embed the URLs.
  try {
    const assetManifest = await fingerprintPledgeAssets(config);
    setPledgeAssetManifest(assetManifest);
    if (Object.keys(assetManifest.urls).length > 0) {
      console.log(`  ✓ Fingerprinted ${Object.keys(assetManifest.urls).length} asset(s)`);
    }
  } catch (err) {
    // Stable URLs keep working — a fingerprinting failure must not fail builds.
    console.warn(`  ⚠ Asset fingerprinting skipped: ${err instanceof Error ? err.message : err}`);
  }

  // Image addresses in the pages carry the file's content hash.
  setImageVersions(await writeImageVersions(config));

  // 5. Load all bundled modules for SSG (reads from .pledge/ output, not esbuild)
  const moduleLoader = createModuleLoader(config, false, undefined, adapter);
  const modules = await moduleLoader.loadAll(routes);

  // 6. Generate static pages or full static export
  // SRI hashes for framework-emitted assets — static HTML carries
  // integrity="sha384-…" on /__pledge__/* script/link tags so a tampered
  // asset can't execute. (No CSP nonce on static pages — a nonce frozen
  // into shared markup is worthless.)
  let buildFailed = false;
  const unloadable = routes.filter((r) => isBrokenModule(moduleLoader.loadError?.(r.filePath)));
  if (unloadable.length > 0) {
    // Every request for these would fail: that is not a finished build.
    buildFailed = true;
    for (const r of unloadable) console.error(`  ✗ ${relative(config.rootDir, r.filePath)} cannot be loaded: ${(moduleLoader.loadError?.(r.filePath) as Error).message.split('\n')[0]}`);
  }
  let assetIntegrity: Record<string, string> = {};
  try {
    assetIntegrity = await computeAssetIntegrity(config, false);
  } catch {
    // Best-effort — never fail the build on hashing.
  }
  const { applyScriptSecurity, findExternalAssetsWithoutIntegrity } = await import('pledgestack-core');
  // Third-party <script src>/<link href> without integrity execute with full
  // page privilege if that CDN is compromised — collect flagged URLs across
  // all emitted pages and warn once at the end.
  const unprotectedExternalAssets = new Set<string>();
  const stampSri = (html: string) => {
    for (const url of findExternalAssetsWithoutIntegrity(html)) {
      unprotectedExternalAssets.add(url);
    }
    return applyScriptSecurity(html, { assetIntegrity, strict: config.security === 'strict' });
  };
  // CONTRACT-V3 §5: static pages get their own entries from pledgepack's
  // manifest (or no script at all) instead of the generic client.js tag.
  const { loadRouteAssets, pageAssetsFor, injectRouteAssets } = await import('pledgestack-server');
  const routeAssets = loadRouteAssets(config);
  const withRouteAssets = (html: string, filePath: string | undefined) => {
    if (!routeAssets || !filePath) return html;
    const page = pageAssetsFor(routeAssets, config.rootDir, filePath);
    return page ? injectRouteAssets(html, page) : html;
  };
  const { createRouter: createStaticRouter } = await import('pledgestack-core');
  const staticRouter = createStaticRouter(routes, config);
  // `render: 'html'` pages are pledgestack-html nodes: prerendering and the
  // static export must render them through the html adapter, not React.
  if (config.render === 'html') {
    const { initRenderer } = await import('pledgestack-core');
    await initRenderer(config);
  }

  if (config.output === 'export') {
    console.log('  → Generating static export...');
    const { createRouter } = await import('pledgestack-core');
    const router = createRouter(routes, config);
    const result = await generateStaticExport({
      config,
      routes,
      outputDir: outDir,
      modules: modules as Map<string, { generateStaticParams?: () => Promise<Record<string, string>[]> }>,
      // Render only — generateStaticExport writes the HTML to the correct,
      // param-substituted path itself (this callback must not write, or dynamic
      // routes collide on a literal `:slug.html`).
      renderPage: async (route, params) => {
        const match = router.match(route.pattern);
        if (!match) throw new Error(`No match for route: ${route.pattern}`);
        const html = await withoutRequest(() => renderSSR({
          config,
          match: { ...match, params },
          tree: router.tree,
          modules: modules as Map<string, import('pledgestack-core').PageModule>,
        })).catch((err: unknown) => {
          if (!(err instanceof RequestDataError)) throw err;
          // Nobody's session exists at build time, and the exported file is
          // the same for every visitor: say which files to change.
          const name = (file: string) => relative(config.rootDir, file).replaceAll('\\', '/');
          const layouts = router.getLayouts(match).map((l) => name(l.filePath));
          throw new Error(
            `${name(route.filePath)}${layouts.length > 0 ? ` or its layout (${layouts.join(', ')})` : ''} ${err.message}, ` +
            "which a static export does not have. Load that part in the browser, or remove output: 'export' to render the page per request.",
          );
        });
        return stampSri(withRouteAssets(html, route.filePath));
      },
    });

    for (const file of result.writtenFiles) {
      console.log(`  ✓ Exported: ${file}`);
    }
    for (const err of result.errors) {
      console.error(`  ✗ Failed: ${err.route} — ${err.error}`);
    }
    if (result.errors.length > 0) {
      // A route that failed to render is a missing page in the deployed site —
      // do not report success (CI would ship it).
      buildFailed = true;
    }
    console.log(`  ✓ Static export complete: ${result.writtenFiles.length} pages\n`);

    // A static host has no /_pledge/image endpoint: render the variants the
    // pages reference now and point the pages at the files.
    const { optimizeStaticImages, exportSocialImages } = await import('./static-images');
    const images = await optimizeStaticImages({
      outDir,
      publicDir: join(config.rootDir, config.publicDir),
      skipDirs: new Set([...STATIC_SITE_SKIP_DIRS, '__pledge__']),
    });
    if (images.written > 0) {
      console.log(`  ✓ Images: ${images.written} variant(s) in __pledge__/img/, ${images.pages} page(s) rewritten`);
    }
    if (images.fallbacks > 0) {
      console.warn(`  ⚠ Images: sharp is not installed — ${images.fallbacks} image URL(s) point at the unresized original (or were dropped from srcset). Add sharp to optimize them.`);
    }
    const cards = await exportSocialImages({
      outDir,
      skipDirs: new Set([...STATIC_SITE_SKIP_DIRS, '__pledge__']),
      render: async (pathname) => {
        const card = await tryServeOgImage(pathname, config, routes, moduleLoader);
        return card?.status === 200 && card.headers['Content-Type'] === 'image/png' ? Buffer.from(String(card.body), 'base64') : null;
      },
    });
    if (cards.written > 0) console.log(`  ✓ Social images: ${cards.written} in __pledge__/img/`);
    for (const path of cards.failed.slice(0, 5)) {
      console.warn(`  ⚠ Social image not drawn, its tag was left out: ${path}`);
    }
    for (const url of images.missing.slice(0, 5)) {
      console.warn(`  ⚠ Image source not found in public/: ${url}`);
    }
  } else {
    const staticPages = await generateStaticPages({
      config,
      routes,
      modules: modules as Map<string, import('pledgestack-core').PageModule>,
      onPerRequest: ({ path, reason }) => console.log(`  ○ Per request: ${path} (${reason})`),
    });

    for (const [path, html] of staticPages) {
      const filePath = join(outDir, path === '/' ? 'index.html' : `${path}.html`);
      await mkdir(join(filePath, '..'), { recursive: true });
      await writeFile(filePath, stampSri(withRouteAssets(html, staticRouter.match(path)?.route.filePath)));
      console.log(`  ✓ Generated: ${path}`);
    }
  }

  // 7. Copy public directory
  await copyPublicDir(config);

  // Plugin buildEnd hooks run before staging: they write files the static
  // site must ship (the sitemap plugin's sitemap.xml / robots.txt).
  await pluginRunner.runBuildEnd(config);

  // 8. The folder static hosts publish (`pledge deploy` to Cloudflare
  // Pages, Netlify, Vercel): pages, client assets and public/ only.
  const staged = await stageStaticSite(outDir);
  console.log(`  ✓ Static site: ${staged} files in ${relative(config.rootDir, join(outDir, STATIC_SITE_DIR))}`);

  if (unprotectedExternalAssets.size > 0) {
    console.warn('\n  ⚠ External subresources without integrity attributes:');
    for (const url of [...unprotectedExternalAssets].slice(0, 10)) {
      console.warn(`    ${url}`);
    }
    if (unprotectedExternalAssets.size > 10) {
      console.warn(`    … and ${unprotectedExternalAssets.size - 10} more`);
    }
    console.warn('    Add integrity="sha384-…" or self-host — a compromised CDN would execute with full page privilege.');
  }

  // ROADMAP goal 56: no third-party requests by default — warn for every
  // external origin the built HTML/CSS/JS would make the browser contact.
  try {
    const external = await scanBuildForExternalOrigins(outDir, { allow: config.egress?.allow?.map((h) => `https://${h}`) });
    for (const line of formatExternalOriginWarnings(external)) console.warn(line);
  } catch (err) {
    console.warn(`  ⚠ External-origin scan skipped: ${err instanceof Error ? err.message : err}`);
  }


  // Generate SBOM for supply chain security (+ sha256 sidecar so deploy
  // pipelines can pin the artifact — SECURITY-100 G-67; full sigstore
  // signing rides the ⇄ PP-84 contract).
  try {
    const { writeSBOM } = await import('pledgestack-server');
    const sbomPath = writeSBOM(config.rootDir, join(config.rootDir, config.outDir));
    const { createHash } = await import('node:crypto');
    const { readFileSync, writeFileSync } = await import('node:fs');
    const sha = createHash('sha256').update(readFileSync(sbomPath)).digest('hex');
    writeFileSync(`${sbomPath}.sha256`, `${sha}  ${sbomPath.split(/[\\/]/).pop()}\n`);
    console.log(`  ✓ SBOM written to ${sbomPath} (+ .sha256)`);
    // VEX: the app's own statements (security/vex.json) about known
    // vulnerabilities in what the SBOM lists. A bad statement fails the build:
    // a VEX file that is wrong is worse than none.
    const { writeVex, VexError } = await import('pledgestack-server');
    try {
      const vex = writeVex(config.rootDir, join(config.rootDir, config.outDir), sbomPath);
      if (vex.path) console.log(`  ✓ VEX written to ${vex.path} (${vex.statements} statement(s))`);
    } catch (err) {
      if (err instanceof VexError) {
        console.error(`\n  ✖ ${err.message}\n`);
        process.exit(1);
      }
      throw err;
    }
    // ROADMAP goal 55: Ed25519 signature when PLEDGE_SBOM_SIGN_KEY is set.
    const { signSbom, signSbomEd25519 } = await import('pledgestack-server');
    const edSigned = signSbomEd25519(sbomPath);
    if (edSigned) console.log(`  ✓ SBOM signed (ed25519 ${edSigned.publicKey.slice(0, 16)}…) → ${edSigned.signaturePath}`);
    // G-67: opt-in sigstore signing (PLEDGE_SBOM_SIGN=1, cosign on PATH).
    if (process.env.PLEDGE_SBOM_SIGN === '1') {
      const signed = signSbom(sbomPath);
      if (signed) console.log(`  ✓ SBOM signed → ${signed.signaturePath}`);
      else console.warn('  ⚠ PLEDGE_SBOM_SIGN=1 but cosign signing failed — is cosign installed?');
    }
  } catch (err) {
    console.warn(`  ⚠ SBOM generation failed: ${err}`);
  }

  // Zero-config supply-chain pass: secret scan + license compliance. Nobody
  // enables these voluntarily — they run on every build. 'warn' (default)
  // prints findings; 'strict' fails the build; 'off' skips entirely.
  const supplyChainMode = config.supplyChain ?? 'warn';
  if (supplyChainMode !== 'off') {
    try {
      const { scanForSecrets, checkLicenseCompliance, isImageLibraryLicense } = await import('pledgestack-server');
      let findings = 0;

      const secrets = scanForSecrets(config.rootDir);
      if (!secrets.passed) {
        findings += secrets.findings.length;
        console.warn(`\n  ⚠ Supply chain: ${secrets.findings.length} possible secret(s) in source files:`);
        for (const f of secrets.findings.slice(0, 10)) {
          console.warn(`    ${f.file}:${f.line} — ${f.type} (${f.severity})`);
        }
        if (secrets.findings.length > 10) {
          console.warn(`    … and ${secrets.findings.length - 10} more`);
        }
      }

      // Also scan the emitted bundle — inlining can bake a credential into
      // the shipped JS even when the source pattern didn't match (e.g. an
      // env value interpolated at build time).
      const bundleSecrets = scanForSecrets(join(config.rootDir, config.outDir), {
        extensions: ['.js', '.mjs', '.cjs', '.html', '.css'],
      });
      if (!bundleSecrets.passed) {
        findings += bundleSecrets.findings.length;
        console.warn(`\n  ⚠ Supply chain: ${bundleSecrets.findings.length} possible secret(s) in the EMITTED bundle:`);
        for (const f of bundleSecrets.findings.slice(0, 10)) {
          console.warn(`    ${f.file}:${f.line} — ${f.type} (${f.severity})`);
        }
        if (bundleSecrets.findings.length > 10) {
          console.warn(`    … and ${bundleSecrets.findings.length - 10} more`);
        }
      }

      const licenses = checkLicenseCompliance(config.rootDir).violations;
      const violations = licenses.filter((v) => !isImageLibraryLicense(v));
      if (violations.length < licenses.length) {
        console.log('  → Licenses: the image library (sharp, libvips) is LGPL-3.0-or-later, used as a separate library');
      }
      if (violations.length > 0) {
        findings += violations.length;
        console.warn(`\n  ⚠ Supply chain: ${violations.length} license violation(s):`);
        for (const v of violations.slice(0, 10)) {
          console.warn(`    ${v.packageName}@${v.version} — ${v.license} (${v.category})`);
        }
      }

      if (findings > 0 && supplyChainMode === 'strict') {
        console.error(`\n  ✗ Supply chain check failed in strict mode (${findings} finding(s))\n`);
        process.exit(1);
      }
    } catch (err) {
      console.warn(`  ⚠ Supply chain scan failed: ${err}`);
    }
  }

  // Purge CDN cache if configured
  if (config.cdn) {
    const paths = config.cdn.paths ?? [];
    if (paths.length === 0) {
      console.warn('  ⚠ CDN purge skipped: no cdn.paths configured');
    } else {
      try {
        const { purgeCache } = await import('pledgestack-server');
        const result = await purgeCache(paths, config.cdn);
        if (result.success) {
          console.log(`  ✓ CDN cache purged (${result.purged} path${result.purged === 1 ? '' : 's'})`);
        } else {
          console.warn(`  ⚠ CDN purge failed: ${result.errors?.join(', ') ?? 'unknown error'}`);
        }
      } catch (err) {
        console.warn(`  ⚠ CDN purge failed: ${err}`);
      }
    }
  }

  if (buildFailed) {
    console.error('\n  ✗ Build finished with errors (see failed routes above).\n');
    process.exit(1);
  }

  // ROADMAP goal 79: measured client JS per page against its budget.
  try {
    const { jsBudgetReportFromManifest, formatJsBudgetReport } = await import('pledgestack-bundler-pledgepack');
    const report = jsBudgetReportFromManifest(join(config.rootDir, config.outDir, '__pledge_ps_manifest.json'), config.jsBudgets);
    if (report && report.routes.length) console.log(`\n${formatJsBudgetReport(report, { strict: config.security === 'strict' })}`);
  } catch (err) {
    console.warn(`  ⚠ JS budget report skipped: ${err}`);
  }
  // Size history for `pledge report build` (outside .pledge/, which
  // `pledge verify` compares; unchanged sizes add no entry).
  try {
    const { buildReportFromManifest, recordBuildHistory, BUILD_HISTORY_FILE } = await import('./build-report');
    const report = await buildReportFromManifest(join(config.rootDir, config.outDir, '__pledge_ps_manifest.json'), config.jsBudgets);
    if (report && report.routes.length) recordBuildHistory(join(config.rootDir, BUILD_HISTORY_FILE), report, { commit: gitCommit(config.rootDir) });
  } catch (err) {
    console.warn(`  ⚠ Build history not recorded: ${err instanceof Error ? err.message : err}`);
  }

  // Onion mode: no page may load anything from a clearnet host (docs/onion.md).
  if (config.onion && config.onion.noClearnet !== false) {
    const { scanForClearnet, formatClearnetLoads } = await import('./onion');
    const loads = scanForClearnet(config);
    for (const line of formatClearnetLoads(loads)) (loads.length ? console.error : console.log)(line);
    if (loads.length) process.exit(1);
  }

  // ROADMAP-2 goal 153: record every output file for `pledge start --verify`.
  try {
    const { writeBuildIntegrity } = await import('pledgestack-server');
    const rec = writeBuildIntegrity(join(config.rootDir, config.outDir));
    console.log(`  ✓ Build integrity record: ${Object.keys(rec.files).length} files${rec.signature ? ', signed' : ''}`);
  } catch (err) {
    console.error(`\n  ✗ Could not write the build integrity record: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  // A build on Vercel (a Git push): it deploys `.vercel/output`.
  if (process.env.VERCEL === '1') {
    try {
      const { buildVercelOutput, describeVercelOutput } = await import('./vercel-output');
      describeVercelOutput(await buildVercelOutput(config));
    } catch (err) {
      console.error(`\n  ✗ ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }

  console.log('\n  Build complete!\n');
}

/**
 * Bundler policy: PledgePack is the only supported production bundler.
 * The Vite adapter remains supported for `pledge dev` (JS-only
 * environments where the native PledgePack binary can't run) and for
 * single-file transforms, but `pledge build` output must come from
 * PledgePack — the route manifest (__pledge_ps_manifest.json), the
 * server-module layout, and the client asset pipeline are only emitted by
 * the PledgePack path; a Vite build has no manifest coverage to verify
 * against. Set PLEDGE_ALLOW_VITE_BUILD=1 to force an unsupported Vite
 * build (CI / debugging only). Under `security: 'strict'` the escape hatch
 * is closed — an env var alone must not weaken a high-security deployment.
 */
export function assertProductionBundler(
  bundler: string,
  env: NodeJS.ProcessEnv = process.env,
  security?: 'standard' | 'strict',
): void {
  if (bundler !== 'vite') return;
  if (env.PLEDGE_ALLOW_VITE_BUILD === '1' && security !== 'strict') return;
  if (env.PLEDGE_ALLOW_VITE_BUILD === '1' && security === 'strict') {
    console.error('\n  ✖ security: "strict" forbids the PLEDGE_ALLOW_VITE_BUILD escape hatch.');
    console.error('    A Vite production build cannot be forced — remove security: "strict"');
    console.error('    or build with the PledgePack bundler.\n');
    process.exit(1);
  }
  console.error('\n  ✖ bundler: "vite" is not a supported production bundler.');
  console.error('    PledgePack is the production bundler for PledgeJS — the route');
  console.error('    manifest, server-module layout, and asset pipeline depend on it.');
  console.error('    Options:');
  console.error('      • Remove bundler: "vite" from pledge.config.ts (pledgepack is the default)');
  console.error('      • Keep bundler: "vite" for `pledge dev` only');
  console.error('      • Force an unsupported build: PLEDGE_ALLOW_VITE_BUILD=1 pledge build\n');
  process.exit(1);
}

/** The checkout's short commit, or undefined outside git. */
function gitCommit(cwd: string): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Subfolder of the build output that static hosts publish. */
export const STATIC_SITE_DIR = 'static';

/** Build-output folders and files that must never reach a static host. */
const STATIC_SITE_SKIP_DIRS = new Set([STATIC_SITE_DIR, 'server', 'client', 'report', 'public', 'node_modules', 'cache']);
const STATIC_SITE_SKIP_ASSETS = new Set(['build-integrity.json']);

/**
 * Writes `<outDir>/static/`: what a static host should serve, and nothing
 * else. The build output root also holds server bundles, manifests and the
 * SBOM, so publishing it whole would leak server code; publishing only
 * `public/` (as the deploy targets used to) shipped no pages at all.
 *
 * - every `.html` page under the output root (outside the folders above),
 * - `__pledge__/` client assets (minus the integrity record and source maps),
 * - the browser code from `client/`, under `__pledge__/client/`,
 * - the copied `public/` files on top, as `pledge start` serves them first.
 *
 * Returns the number of files written.
 */
export async function stageStaticSite(outDir: string): Promise<number> {
  const { rm } = await import('node:fs/promises');
  const dest = join(outDir, STATIC_SITE_DIR);
  await rm(dest, { recursive: true, force: true });
  let count = 0;
  const copyInto = async (src: string, to: string) => {
    await mkdir(join(to, '..'), { recursive: true });
    await copyFile(src, to);
    count++;
  };
  async function pages(dir: string, rel: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const src = join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (rel === '' && (STATIC_SITE_SKIP_DIRS.has(entry.name) || entry.name === '__pledge__')) continue;
        await pages(src, relPath);
      } else if (entry.isFile() && entry.name.endsWith('.html')) {
        await copyInto(src, join(dest, relPath));
      }
    }
  }
  async function tree(dir: string, to: string, filter: (name: string) => boolean): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      const src = join(dir, entry.name);
      if (entry.isDirectory()) await tree(src, join(to, entry.name), filter);
      else if (entry.isFile() && filter(entry.name)) await copyInto(src, join(to, entry.name));
    }
  }
  await pages(outDir, '');
  // Root-level crawler files written by plugins (sitemap plugin). public/
  // is copied after, so an app's own robots.txt still wins.
  for (const entry of await readdir(outDir, { withFileTypes: true })) {
    if (entry.isFile() && (entry.name === 'robots.txt' || /^sitemap[\w-]*\.xml$/.test(entry.name))) {
      await copyInto(join(outDir, entry.name), join(dest, entry.name));
    }
  }
  await tree(join(outDir, '__pledge__'), join(dest, '__pledge__'), (n) => !STATIC_SITE_SKIP_ASSETS.has(n) && !n.endsWith('.map'));
  // The pages' own scripts and styles (pledgepack's chunks). The compressed
  // copies are for `pledge start`: static hosts compress by themselves.
  await tree(join(outDir, 'client'), join(dest, '__pledge__', 'client'), (n) => /\.(?:js|css)$/.test(n));
  // public/ was already filtered for dotfiles by copyPublicDir.
  await tree(join(outDir, 'public'), dest, () => true);
  return count;
}

export async function copyPublicDir(config: PledgeConfig): Promise<void> {
  const publicDir = join(config.rootDir, config.publicDir);
  const outPublic = join(config.rootDir, config.outDir, 'public');

  async function copyDir(src: string, dest: string, top: boolean): Promise<number> {
    let count = 0;
    const entries = await readdir(src, { withFileTypes: true });
    await mkdir(dest, { recursive: true });
    for (const entry of entries) {
      // Dotfiles (.env, .git, .DS_Store) land in public/ by accident: never
      // ship them. A static host serving the output would publish them.
      // .well-known/ (security.txt, ACME) stays.
      if (entry.name.startsWith('.') && !(top && entry.name === '.well-known' && entry.isDirectory())) {
        console.warn(`  ⚠ Skipped ${relative(config.rootDir, join(src, entry.name))}: dotfiles are never published`);
        continue;
      }
      const srcPath = join(src, entry.name);
      const destPath = join(dest, entry.name);
      if (relative(publicDir, srcPath).replace(/\\/g, '/') === '.well-known/security.txt' && isPlaceholderSecurityTxt(await readFile(srcPath, 'utf-8'))) {
        console.warn('  ⚠ Skipped .well-known/security.txt: it still names security@example.com. Put your own security contact in it to publish it.');
        continue;
      }
      if (entry.isDirectory()) {
        count += await copyDir(srcPath, destPath, false);
      } else {
        await copyFile(srcPath, destPath);
        count++;
      }
    }
    return count;
  }

  try {
    const total = await copyDir(publicDir, outPublic, true);
    console.log(`  ✓ Copied ${total} public assets`);
  } catch (err) {
    // A missing public directory is fine; anything else (permissions, a failed
    // copy) would silently ship a site without its assets.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  // app/favicon.ico is served at /favicon.ico; one in public/ wins.
  const favicon = join(config.rootDir, config.appDir, 'favicon.ico');
  if (existsSync(favicon) && !existsSync(join(outPublic, 'favicon.ico'))) {
    await mkdir(outPublic, { recursive: true });
    await copyFile(favicon, join(outPublic, 'favicon.ico'));
  }
}

/** One built file's third-party references (ROADMAP goal 56). */
export interface ExternalOriginFinding extends ExternalOriginRef {
  /** Path relative to the output directory, `/`-separated. */
  file: string;
}

/** Skipped while walking the output: server bundles never run in the browser. */
const SCAN_SKIP_DIRS = new Set(['server', 'node_modules', 'cache', '.cache']);
const SCAN_MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * ROADMAP goal 56: walks the build output and lists every external origin
 * referenced by client-facing HTML, CSS and JS (server bundles are skipped).
 * `allow` lists origins the app opted into.
 */
export async function scanBuildForExternalOrigins(
  outDir: string,
  options: { allow?: readonly string[] } = {},
): Promise<ExternalOriginFinding[]> {
  const findings: ExternalOriginFinding[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SCAN_SKIP_DIRS.has(e.name)) await walk(abs, relPath);
        continue;
      }
      const kind = externalOriginKind(e.name);
      if (!kind || !e.isFile()) continue;
      if ((await stat(abs)).size > SCAN_MAX_FILE_BYTES) continue;
      const text = await readFile(abs, 'utf-8');
      for (const ref of findExternalOrigins(text, kind, options)) findings.push({ ...ref, file: relPath });
    }
  };
  await walk(outDir, '');
  return findings.sort((a, b) => a.origin.localeCompare(b.origin) || a.file.localeCompare(b.file));
}

/** Warning lines for `pledge build` (empty when the output is self-contained). */
export function formatExternalOriginWarnings(findings: readonly ExternalOriginFinding[]): string[] {
  if (findings.length === 0) return [];
  const byOrigin = new Map<string, ExternalOriginFinding[]>();
  for (const f of findings) byOrigin.set(f.origin, [...(byOrigin.get(f.origin) ?? []), f]);
  const lines = [`\n  ⚠ Third-party requests: the build output contacts ${byOrigin.size} external origin(s):`];
  for (const [origin, refs] of byOrigin) {
    const first = refs[0];
    lines.push(`    ${origin} — ${first.via} in ${first.file}${refs.length > 1 ? ` (+${refs.length - 1} more)` : ''}`);
  }
  lines.push('    Self-host these (pledgestack-font, pledgestack-image) — the default CSP (default-src \'self\') blocks them, and each one leaks visitor IPs to a third party.');
  return lines;
}
