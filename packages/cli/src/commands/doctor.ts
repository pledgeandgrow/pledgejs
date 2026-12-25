import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { scanAppDir, resolveRoutes } from 'pledgestack-core';
import { FILE_CONVENTIONS } from 'pledgestack-shared';
import type { PledgeConfig, ResolvedRoute } from 'pledgestack-shared';
import { checkVisionPosture } from './doctor-vision';
import { applyDoctorFixes, type DoctorFixId } from './doctor-fix';
import { checkRbacLocales } from './doctor-rbac';
import { checkHorizontalScaling } from './doctor-scaling';
import { checkSignInGuards } from './doctor-signin';
import { checkLaunch, checkNodeVersion } from './doctor-launch';
import { parseJsonc } from '../jsonc';

export interface Diagnostic {
  level: 'error' | 'warning' | 'info' | 'ok';
  category: string;
  message: string;
  fix?: string;
  /** Set when `pledge doctor --fix` can apply the fix itself (goal 123). */
  fixId?: DoctorFixId;
}

/**
 * pledgestack doctor — Diagnoses and reports common PledgeStack project issues.
 *
 * With --production flag, also checks production environment settings
 * (debug flags, NODE_ENV, required production env).
 */
export async function doctorCommand(config: PledgeConfig, opts?: { production?: boolean; fix?: boolean; json?: boolean }): Promise<void> {
  let diagnostics = await runDoctorChecks(config, opts);
  if (opts?.fix) {
    // A fix can uncover the next problem (an app/ dir lets the route checks
    // run), so repeat until nothing changes.
    const applied: string[] = [];
    for (let pass = 0; pass < 5; pass++) {
      const done = applyDoctorFixes(config, diagnostics);
      if (!done.length) break;
      applied.push(...done);
      diagnostics = await runDoctorChecks(config, opts);
    }
    const say = opts.json ? console.error : console.log;
    say(applied.length ? bold('\n[Fixed]') : '\nNothing to fix automatically.');
    for (const a of applied) say(`  ${green('✓')} ${a}`);
  }

  const errors = diagnostics.filter((d) => d.level === 'error');
  const warnings = diagnostics.filter((d) => d.level === 'warning');
  if (opts?.json) {
    process.stdout.write(`${JSON.stringify({ schema: 'pledge-doctor/v1', errors: errors.length, warnings: warnings.length, diagnostics }, null, 2)}\n`);
    process.exitCode = errors.length > 0 ? 1 : 0;
    return;
  }

  // Print results
  printDiagnostics(diagnostics);

  if (errors.length > 0) {
    console.log(`\n${red('✗')} ${errors.length} error(s) found`);
    process.exit(1);
  } else if (warnings.length > 0) {
    console.log(`\n${yellow('⚠')} ${warnings.length} warning(s) found`);
  } else {
    console.log(`\n${green('✓')} All checks passed!`);
  }
}

/** Runs every doctor check and returns the diagnostics (no output). */
export async function runDoctorChecks(config: PledgeConfig, opts?: { production?: boolean }): Promise<Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];

  checkNodeVersion(diagnostics);

  // Check config file
  checkConfigFile(config, diagnostics);

  // Check app directory
  checkAppDir(config, diagnostics);

  // Check routes
  await checkRoutes(config, diagnostics);

  // Check TypeScript config
  checkTsConfig(config, diagnostics);

  // Check package.json
  checkPackageJson(config, diagnostics);

  // Check public directory
  checkPublicDir(config, diagnostics);

  // Check environment files
  checkEnvFiles(config, diagnostics);

  // Check build output
  checkBuildOutput(config, diagnostics);

  // Check dependencies
  checkDependencies(config, diagnostics);

  // Security posture (SECURITY-100 G-68): .env tracked? default/weak secrets?
  // debug flags in prod? unverified binary overrides?
  checkSecurityPosture(config, diagnostics);

  // ROADMAP goal 89: capabilities, secrets, CSP/opt-outs, session mode,
  // pledgepack version, shared rate-limit store.
  checkVisionPosture(config, diagnostics, { production: opts?.production });

  // ROADMAP-2 goal 184: multi-instance apps keep no state in process memory.
  checkHorizontalScaling(config, diagnostics);
  checkRbacLocales(config, diagnostics);
  // ROADMAP-5 goal 520: every sign-in is behind the brute-force guard.
  await checkSignInGuards(config, diagnostics);

  // ROADMAP-2 goal 144: CSP / Trusted Types violations seen by the built-in
  // report endpoint.
  await checkCspReports(config, diagnostics);

  // Production-specific checks
  if (opts?.production) {
    checkNoDebugEnv(config, diagnostics);
    checkProductionEnv(config, diagnostics);
    checkLaunch(config, diagnostics);
  }
  return diagnostics;
}

function checkConfigFile(config: PledgeConfig, diags: Diagnostic[]): void {
  const configPaths = [
    join(config.rootDir, 'pledge.config.ts'),
    join(config.rootDir, 'pledge.config.js'),
    join(config.rootDir, 'pledge.config.mjs'),
  ];

  const found = configPaths.find((p) => existsSync(p));
  if (found) {
    diags.push({ level: 'ok', category: 'Config', message: `Found config: ${found}` });
  } else {
    diags.push({
      level: 'info',
      category: 'Config',
      message: 'No pledge.config.ts found — using defaults',
    });
  }
}

function checkAppDir(config: PledgeConfig, diags: Diagnostic[]): void {
  const appPath = join(config.rootDir, config.appDir);
  if (!existsSync(appPath)) {
    diags.push({
      level: 'error',
      category: 'App Dir',
      message: `App directory not found: ${appPath}`,
      fix: `Create the directory: mkdir -p ${config.appDir}`,
      fixId: 'app-dir',
    });
    return;
  }

  const stat = statSync(appPath);
  if (!stat.isDirectory()) {
    diags.push({
      level: 'error',
      category: 'App Dir',
      message: `App path is not a directory: ${appPath}`,
    });
    return;
  }

  diags.push({ level: 'ok', category: 'App Dir', message: `App directory exists: ${appPath}` });
}

async function checkRoutes(config: PledgeConfig, diags: Diagnostic[]): Promise<void> {
  try {
    const appPath = join(config.rootDir, config.appDir);
    if (!existsSync(appPath)) return;

    const files = await scanAppDir(appPath);
    const routes = resolveRoutes(files, config);

    diags.push({ level: 'ok', category: 'Routes', message: `Found ${routes.length} route(s)` });

    // Check for root page
    // A root layout also has pattern '/', so it must not count as the page.
    const rootPage = routes.find((r: ResolvedRoute) => !r.isLayout && (r.pattern === '/' || r.pattern === ''));
    if (!rootPage) {
      diags.push({
        level: 'warning',
        category: 'Routes',
        message: 'No root page (app/page.tsx) found',
        fix: 'Create app/page.tsx for the home page',
        fixId: 'root-page',
      });
    }

    // Check for root layout
    const rootLayout = routes.find((r: ResolvedRoute) =>
      r.isLayout && (r.pattern === '/' || r.pattern === '' || r.filePath.endsWith('layout.tsx') && !r.pattern.includes('/'))
    );
    if (!rootLayout) {
      // Fallback: check if app/layout.tsx exists directly
      const layoutPath = join(config.rootDir, config.appDir, 'layout.tsx');
      if (!existsSync(layoutPath)) {
        diags.push({
          level: 'warning',
          category: 'Routes',
          message: 'No root layout (app/layout.tsx) found',
          fix: 'Create app/layout.tsx for the root layout',
          fixId: 'root-layout',
        });
      }
    }

    // Check for not-found — a not-found.tsx grouped with a page/layout sets
    // `notFoundFilePath` on that route rather than producing a standalone
    // isNotFound route, so check the scanned files directly.
    const hasNotFound = files.some((f) => f.convention === FILE_CONVENTIONS['not-found']);
    if (!hasNotFound) {
      diags.push({
        level: 'info',
        category: 'Routes',
        message: 'No not-found.tsx found — default 404 will be used',
      });
    }
  } catch (err) {
    diags.push({
      level: 'error',
      category: 'Routes',
      message: `Failed to scan routes: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

function checkTsConfig(config: PledgeConfig, diags: Diagnostic[]): void {
  const tsconfigPath = join(config.rootDir, 'tsconfig.json');
  if (!existsSync(tsconfigPath)) {
    diags.push({
      level: 'warning',
      category: 'TypeScript',
      message: 'No tsconfig.json found',
      fix: 'Run: pledge init, which writes one',
    });
    return;
  }

  diags.push({ level: 'ok', category: 'TypeScript', message: 'tsconfig.json found' });

  try {
    const content = readFileSync(tsconfigPath, 'utf-8');
    // tsconfig.json may hold comments, and `tsc --init` writes many.
    const tsconfig = parseJsonc(content) as { compilerOptions?: { jsx?: string } };

    if (!tsconfig.compilerOptions?.jsx) {
      diags.push({
        level: 'warning',
        category: 'TypeScript',
        message: 'jsx option not set in tsconfig.json',
        fix: 'Set "compilerOptions.jsx": "react-jsx" in tsconfig.json',
        fixId: 'tsconfig-jsx',
      });
    }


  } catch {
    diags.push({
      level: 'error',
      category: 'TypeScript',
      message: 'Failed to parse tsconfig.json',
    });
  }
}

function checkPackageJson(config: PledgeConfig, diags: Diagnostic[]): void {
  const pkgPath = join(config.rootDir, 'package.json');
  if (!existsSync(pkgPath)) {
    diags.push({
      level: 'error',
      category: 'Package',
      message: 'No package.json found',
      fix: 'Run: npm init -y',
    });
    return;
  }

  diags.push({ level: 'ok', category: 'Package', message: 'package.json found' });

  try {
    const content = readFileSync(pkgPath, 'utf-8');
    const pkg = JSON.parse(content);

    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };

    // The `pledgestack` meta package bundles core — depending on it satisfies
    // this check; only flag when neither is present.
    if (!allDeps['pledgestack'] && !allDeps['pledgestack-core']) {
      diags.push({
        level: 'error',
        category: 'Package',
        message: 'pledgestack not in dependencies',
        fix: 'Run: pnpm add pledgestack',
      });
    }

    // Pages rendered as HTML need React only for sprouts.
    if (config.render !== 'html' && (!allDeps['react'] || !allDeps['react-dom'])) {
      diags.push({
        level: 'error',
        category: 'Package',
        message: 'react/react-dom not in dependencies',
        fix: 'Run: pnpm add react react-dom',
      });
    }

    if (!allDeps['typescript']) {
      diags.push({
        level: 'warning',
        category: 'Package',
        message: 'typescript not in devDependencies',
      });
    }
  } catch {
    diags.push({
      level: 'error',
      category: 'Package',
      message: 'Failed to parse package.json',
    });
  }
}

function checkPublicDir(config: PledgeConfig, diags: Diagnostic[]): void {
  const publicPath = join(config.rootDir, config.publicDir);
  if (existsSync(publicPath)) {
    diags.push({ level: 'ok', category: 'Public', message: `Public directory exists: ${publicPath}` });
  } else {
    diags.push({
      level: 'info',
      category: 'Public',
      message: `No public directory found at ${publicPath}`,
    });
  }
}

function checkEnvFiles(config: PledgeConfig, diags: Diagnostic[]): void {
  const envFiles = ['.env', '.env.local', '.env.development', '.env.production'];
  const found = envFiles.filter((f) => existsSync(join(config.rootDir, f)));

  if (found.length > 0) {
    diags.push({ level: 'ok', category: 'Env', message: `Found env files: ${found.join(', ')}` });

    // Check for PLEDGE_PUBLIC_ prefix usage
    for (const f of found) {
      const content = readFileSync(join(config.rootDir, f), 'utf-8');
      if (content.includes('PLEDGE_PUBLIC_')) {
        diags.push({
          level: 'ok',
          category: 'Env',
          message: `Found PLEDGE_PUBLIC_ variables in ${f}`,
        });
      }
    }
  } else {
    diags.push({
      level: 'info',
      category: 'Env',
      message: 'No .env files found',
    });
  }
}

export function checkSecurityPosture(config: PledgeConfig, diags: Diagnostic[]): void {
  const root = config.rootDir;

  // .env files must be gitignored — committed secrets are the classic leak.
  const envExists = ['.env', '.env.local', '.env.production'].some((f) => existsSync(join(root, f)));
  if (envExists) {
    const gitignore = join(root, '.gitignore');
    const ignored = existsSync(gitignore) && /^\.env/im.test(readFileSync(gitignore, 'utf8'));
    diags.push(
      ignored
        ? { level: 'ok', category: 'Security', message: '.env files exist and .gitignore covers .env*' }
        : {
            level: 'warning',
            category: 'Security',
            message: '.env files exist but .gitignore does not ignore .env* — secrets could be committed',
            fix: "Add '.env*' to .gitignore",
            fixId: 'gitignore-env',
          },
    );
  }

  // Session/signing secrets must be set and non-trivial for production.
  const secret = process.env.PLEDGE_SECRET ?? process.env.PLEDGE_SESSION_SECRET;
  if (!secret) {
    diags.push({
      level: 'info',
      category: 'Security',
      message: 'No PLEDGE_SECRET / PLEDGE_SESSION_SECRET set — action tokens and sessions are unsigned (dev-only posture)',
    });
  } else if (secret.length < 32 || /^(secret|test|changeme|dev|password)/i.test(secret)) {
    diags.push({
      level: 'warning',
      category: 'Security',
      message: 'Configured secret looks weak or default — use a 256-bit random value in production',
    });
  } else {
    diags.push({ level: 'ok', category: 'Security', message: 'Signing/session secret is configured' });
  }

  // Debug flags in a production context.
  if (process.env.NODE_ENV === 'production') {
    const debug = ['DEBUG', 'PLEDGE_DEBUG', 'PLEDGE_TRACE'].filter((k) => process.env[k]);
    diags.push(
      debug.length > 0
        ? { level: 'warning', category: 'Security', message: `Debug flags set in production: ${debug.join(', ')}`, fix: 'Unset debug env vars in prod' }
        : { level: 'ok', category: 'Security', message: 'No debug flags in production' },
    );
  }

  // PLEDGEPACK_BINARY bypasses the npm-verified resolution path.
  if (process.env.PLEDGEPACK_BINARY) {
    diags.push(
      process.env.PLEDGEPACK_BINARY_SHA256
        ? { level: 'ok', category: 'Security', message: 'PLEDGEPACK_BINARY override is sha256-pinned' }
        : {
            level: 'warning',
            category: 'Security',
            message: 'PLEDGEPACK_BINARY override active without PLEDGEPACK_BINARY_SHA256 — binary is unverified',
          },
    );
  }
}

function checkBuildOutput(config: PledgeConfig, diags: Diagnostic[]): void {
  const outPath = join(config.rootDir, config.outDir);
  // An existing out dir isn't proof of a build — stray files (logs, caches)
  // land there too. Look for artifacts a real `pledge build` produces.
  const hasArtifacts = existsSync(outPath) && readdirSync(outPath).some((e) =>
    e === 'index.html' || e === 'manifest.json' || e === 'server' || e === 'public' || e.endsWith('.js'),
  );
  if (hasArtifacts) {
    diags.push({ level: 'ok', category: 'Build', message: `Build output exists: ${outPath}` });
  } else if (existsSync(outPath)) {
    diags.push({
      level: 'info',
      category: 'Build',
      message: `${outPath} exists but has no build artifacts — run: pledge build`,
    });
  } else {
    diags.push({
      level: 'info',
      category: 'Build',
      message: `No build output found at ${outPath} — run: pledge build`,
    });
  }
}

function checkDependencies(config: PledgeConfig, diags: Diagnostic[]): void {
  // Check for conflicting frameworks
  const pkgPath = join(config.rootDir, 'package.json');
  if (!existsSync(pkgPath)) return;

  try {
    const content = readFileSync(pkgPath, 'utf-8');
    const pkg = JSON.parse(content);
    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };

    const conflicts = ['next', 'nuxt', '@remix-run/react', '@sveltejs/kit', 'astro'];
    for (const conflict of conflicts) {
      if (allDeps[conflict]) {
        diags.push({
          level: 'warning',
          category: 'Conflicts',
          message: `Found "${conflict}" in dependencies — may conflict with PledgeJS`,
          fix: `Remove ${conflict} from package.json`,
        });
      }
    }
  } catch {
    // Already reported in checkPackageJson
  }
}

// ---------------------------------------------------------------------------
// Production checks (--production flag)
// ---------------------------------------------------------------------------

function checkNoDebugEnv(_config: PledgeConfig, diags: Diagnostic[]): void {
  // Check that NODE_ENV is not "development" in production
  if (process.env.NODE_ENV === 'development') {
    diags.push({
      level: 'warning',
      category: 'Production:Env',
      message: 'NODE_ENV is "development" — should be "production" for production builds',
      fix: 'Set NODE_ENV=production before running pledge doctor --production',
    });
  } else if (process.env.NODE_ENV === 'production') {
    diags.push({ level: 'ok', category: 'Production:Env', message: 'NODE_ENV=production' });
  } else {
    diags.push({
      level: 'info',
      category: 'Production:Env',
      message: `NODE_ENV is "${process.env.NODE_ENV ?? 'unset'}" — recommend setting to "production"`,
    });
  }

  // Check for debug env vars
  const debugVars = ['DEBUG', 'PLEDGE_DEBUG', 'RUST_BACKTRACE', 'RUST_LOG'];
  for (const varName of debugVars) {
    const value = process.env[varName];
    if (value && value !== '0' && value !== 'false' && value !== 'off') {
      diags.push({
        level: 'warning',
        category: 'Production:Env',
        message: `${varName}=${value} — debug logging enabled in production`,
        fix: `Unset ${varName} or set to 0/off for production`,
      });
    }
  }
}

function checkProductionEnv(config: PledgeConfig, diags: Diagnostic[]): void {
  // Check for .env.production
  const envProdPath = join(config.rootDir, '.env.production');
  if (existsSync(envProdPath)) {
    diags.push({ level: 'ok', category: 'Production:Env', message: '.env.production found' });

    const content = readFileSync(envProdPath, 'utf-8');
    // Check for common production settings
    if (!content.includes('DATABASE_URL') && !content.includes('DB_URL')) {
      diags.push({
        level: 'info',
        category: 'Production:Env',
        message: 'No DATABASE_URL in .env.production — ensure database is configured',
      });
    }
    // Check for secrets in .env.production (should not be committed)
    const secretPatterns = ['SECRET=', 'PASSWORD=', 'PRIVATE_KEY='];
    for (const pattern of secretPatterns) {
      if (content.includes(pattern)) {
        diags.push({
          level: 'warning',
          category: 'Production:Env',
          message: `Secret found in .env.production matching "${pattern}" — ensure this file is in .gitignore`,
          fix: 'Add .env.production to .gitignore',
        });
        break;
      }
    }
  } else {
    diags.push({
      level: 'info',
      category: 'Production:Env',
      message: 'No .env.production found — production env vars must be set externally',
    });
  }

  // Check .gitignore for .env files
  const gitignorePath = join(config.rootDir, '.gitignore');
  if (existsSync(gitignorePath)) {
    const gitignore = readFileSync(gitignorePath, 'utf-8');
    if (!gitignore.includes('.env') && !gitignore.includes('*.env')) {
      diags.push({
        level: 'warning',
        category: 'Production:Env',
        message: '.gitignore does not exclude .env files — secrets may be committed',
        fix: 'Add .env* to .gitignore',
        fixId: 'gitignore-env',
      });
    } else {
      diags.push({ level: 'ok', category: 'Production:Env', message: '.gitignore excludes .env files' });
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function printDiagnostics(diags: Diagnostic[]): void {

  const categories = new Set(diags.map((d) => d.category));
  for (const category of categories) {
    const catDiags = diags.filter((d) => d.category === category);
    console.log(bold(`\n[${category}]`));
    for (const d of catDiags) {
      const icon = d.level === 'error' ? red('✗') : d.level === 'warning' ? yellow('⚠') : d.level === 'ok' ? green('✓') : blue('ℹ');
      console.log(`  ${icon} ${d.message}`);
      if (d.fix) {
        console.log(`    ${dim('Fix:')} ${d.fix}`);
      }
    }
  }
}

/** Colours for people, not for files, logs or anyone who set NO_COLOR. */
const paint = (code: number) => (s: string): string =>
  (process.stdout.isTTY && !process.env.NO_COLOR) || process.env.FORCE_COLOR ? `\x1b[${code}m${s}\x1b[0m` : s;
const red = paint(31);
const green = paint(32);
const yellow = paint(33);
const blue = paint(34);
const bold = paint(1);
const dim = paint(2);

/** Summarizes `<outDir>/csp-reports.json` (written by the `/__pledge__/csp-report` endpoint). */
export async function checkCspReports(config: PledgeConfig, diags: Diagnostic[]): Promise<void> {
  const { cspReportFile, readCspReportSummary, formatCspReportSummary } = await import('pledgestack-server');
  const summary = readCspReportSummary(cspReportFile(config.rootDir, config.outDir));
  if (!summary || summary.total === 0) {
    diags.push({ level: 'ok', category: 'CSP reports', message: 'No CSP or Trusted Types violations reported' });
    return;
  }
  const enforced = summary.groups.filter((g) => g.disposition === 'enforce').reduce((n, g) => n + g.count, 0);
  diags.push({
    level: enforced > 0 ? 'warning' : 'info',
    category: 'CSP reports',
    message: `${summary.total} violation report(s) in ${summary.groups.length} group(s)${summary.dropped ? `, ${summary.dropped} not grouped` : ''}`,
  });
  for (const line of formatCspReportSummary(summary)) {
    diags.push({ level: 'info', category: 'CSP reports', message: line });
  }
}
