import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

/**
 * SECURITY-100 Section H/J — repo-level supply-chain and CI invariants that
 * live in config rather than code: contract CI (77), pnpm allowBuilds (93),
 * publish provenance (94), coverage floors (95), dependency hygiene (97).
 * These fail if someone quietly edits the workflow/config away.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(repoRoot, ...p), 'utf-8').replace(/\r\n/g, '\n');

/** Top-level YAML block (`key:` followed by indented lines) as raw text. */
function yamlBlock(src: string, key: string): string {
  const m = src.match(new RegExp(`^${key}:\\s*\\n((?:[ \\t]+.*\\n|\\s*#.*\\n)*)`, 'm'));
  return m ? m[1] : '';
}

/** A workflow job's body: from `  <job>:` to the next job at the same indent. */
function jobBlock(src: string, job: string): string {
  const start = src.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
  if (start === -1) return '';
  const rest = src.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next);
}

describe('SECURITY-100 #77: cross-repo contract CI', () => {
  const wf = read('.github', 'workflows', 'contract.yml');

  it('contract.yml exists and runs scripts/check-contract.mjs against the sibling checkout', () => {
    expect(existsSync(join(repoRoot, 'scripts', 'check-contract.mjs'))).toBe(true);
    expect(wf).toMatch(/run:\s*node scripts\/check-contract\.mjs \.\.\/pledgepack/);
    expect(wf).toMatch(/repository:\s*pledgeandgrow\/pledgepack/);
    // It only reads: a step that was tampered with cannot write to the repository.
    expect(wf).toMatch(/^permissions:\r?\n {2}contents: read\r?\n\r?\n/m);
    expect(wf).not.toMatch(/:\s*write\b/);
  });

  it('runs on push, pull_request, a daily schedule and on demand with a selectable ref', () => {
    const on = yamlBlock(wf, 'on');
    expect(on).toMatch(/^\s{2}push:/m);
    expect(on).toMatch(/^\s{2}pull_request:/m);
    expect(on).toMatch(/cron:\s*"[^"]+"/);
    expect(on).toMatch(/workflow_dispatch:[\s\S]*pledgepack_ref:/);
  });

  it('runs the contract test files on this side, and every named file exists', () => {
    const files = [...wf.matchAll(/(packages\/[\w/.-]+\.test\.ts)/g)].map((m) => m[1]);
    expect(files).toEqual(
      expect.arrayContaining([
        'packages/bundler-pledgepack/src/manifest.test.ts',
        'packages/bundler-pledgepack/src/env-contract.test.ts',
        'packages/server/src/dev-proxy.test.ts',
      ]),
    );
    for (const f of files) expect(existsSync(join(repoRoot, f)), f).toBe(true);
    expect(wf).toMatch(/cargo test -p pledgepack-/);
  });
});

describe('SECURITY-100 #93: pnpm allowBuilds is the minimal set', () => {
  it('allows exactly argon2, esbuild, pledgepack and puppeteer to run install scripts', () => {
    const block = yamlBlock(read('pnpm-workspace.yaml'), 'allowBuilds');
    const entries = [...block.matchAll(/^\s+([@\w/.-]+):\s*(\S+)/gm)].map((m) => [m[1], m[2]]);
    expect(Object.fromEntries(entries)).toEqual({
      argon2: 'true',
      esbuild: 'true',
      pledgepack: 'true',
      puppeteer: 'true',
    });
  });

  it('no legacy onlyBuiltDependencies / dangerouslyAllowAllBuilds escape hatch widens it', () => {
    const ws = read('pnpm-workspace.yaml');
    expect(ws).not.toMatch(/dangerouslyAllowAllBuilds\s*:\s*true/);
    expect(ws).not.toMatch(/^onlyBuiltDependencies:/m);
    const npmrc = existsSync(join(repoRoot, '.npmrc')) ? read('.npmrc') : '';
    expect(npmrc).not.toMatch(/dangerously-allow-all-builds\s*=\s*true/);
  });
});

describe('SECURITY-100 #94: npm publish provenance', () => {
  it('release.yml publishes through changesets with NPM_CONFIG_PROVENANCE=true and id-token permission', () => {
    const wf = read('.github', 'workflows', 'release.yml');
    const step = wf.slice(wf.indexOf('changesets/action'));
    expect(step).toMatch(/publish:\s*pnpm release/);
    expect(step).toMatch(/NPM_CONFIG_PROVENANCE:\s*"true"/);
    // pnpm 11 (what changesets runs) ignores NPM_CONFIG_*: without this,
    // pledgestack 0.3.0 went out with no provenance attestation.
    expect(step).toMatch(/PNPM_CONFIG_PROVENANCE:\s*"true"/);
    // Sigstore provenance requires the OIDC token permission.
    expect(wf).toMatch(/id-token:\s*write/);
  });

  it('release.yml publishes from main only, never through a version PR', () => {
    const wf = read('.github', 'workflows', 'release.yml');
    const publish = wf.slice(wf.indexOf('- name: Publish to npm'));
    // changesets/action opens a PR (and pushes a branch) when changesets wait.
    expect(publish).toMatch(/if: steps\.pending\.outputs\.count == '0' && github\.ref == 'refs\/heads\/main'/);
    expect(publish).not.toMatch(/^\s*version:/m);
    expect(wf).not.toMatch(/pull-requests:/);
    // A version bump must pass the release check without hand edits.
    expect(read('package.json')).toMatch(/"version-packages": "changeset version && node scripts\/sync-version\.mjs && /);
  });
});

describe('SECURITY-100 #95: per-package coverage floors', () => {
  let tmp: string | undefined;
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  type Pct = { covered: number; total: number };
  const metric = (covered: number, total = 100): Pct => ({ covered, total });
  const file = (pct: number) => ({
    statements: metric(pct),
    branches: metric(pct),
    functions: metric(pct),
    lines: metric(pct),
  });

  function runFloors(summary: Record<string, unknown>): { status: number | null; out: string } {
    tmp = mkdtempSync(join(tmpdir(), 'pledge-covfloor-'));
    mkdirSync(join(tmp, 'scripts'));
    mkdirSync(join(tmp, 'coverage'));
    copyFileSync(join(repoRoot, 'scripts', 'check-coverage-floors.mjs'), join(tmp, 'scripts', 'check-coverage-floors.mjs'));
    writeFileSync(join(tmp, 'coverage', 'coverage-summary.json'), JSON.stringify(summary));
    const r = spawnSync(process.execPath, [join(tmp, 'scripts', 'check-coverage-floors.mjs')], { encoding: 'utf-8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }

  it('passes when server/auth/api aggregates sit above their floors', () => {
    const r = runFloors({
      total: file(90),
      '/repo/packages/server/src/a.ts': file(99),
      'C:\\repo\\packages\\auth\\src\\b.ts': file(99),
      '/repo/packages/api/src/c.ts': file(99),
      '/repo/packages/client/src/d.ts': file(99),
      '/repo/packages/kit/src/e.ts': file(100),
      '/repo/packages/secret/src/f.ts': file(100),
    });
    expect(r.out).toContain('all per-package coverage floors met');
    expect(r.status).toBe(0);
  });

  it('fails on a package rolled up below its floor even when one file is fully covered', () => {
    const r = runFloors({
      '/repo/packages/server/src/a.ts': file(100),
      '/repo/packages/server/src/b.ts': { ...file(10), statements: metric(10, 400) },
      '/repo/packages/auth/src/b.ts': file(80),
      '/repo/packages/api/src/c.ts': file(80),
      '/repo/packages/client/src/d.ts': file(80),
    });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/server statements: \d+\.\d+% < floor \d+%/);
  });

  it('fails closed when a guarded package has no coverage data', () => {
    const r = runFloors({ '/repo/packages/server/src/a.ts': file(80), '/repo/packages/auth/src/b.ts': file(80) });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/api: no coverage data/);
  });

  it('ci.yml runs the floor check after vitest --coverage', () => {
    const ci = read('.github', 'workflows', 'ci.yml');
    const cov = ci.indexOf('vitest run --coverage');
    const floors = ci.indexOf('node scripts/check-coverage-floors.mjs');
    expect(cov).toBeGreaterThan(-1);
    expect(floors).toBeGreaterThan(cov);
  });
});

describe('SECURITY-100 #97: dependency hygiene', () => {
  it('pnpm-workspace.yaml enforces a 24h minimum release age with only the pledgepack exclusion', () => {
    const ws = read('pnpm-workspace.yaml');
    expect(ws).toMatch(/^minimumReleaseAge:\s*1440\s*$/m);
    const exclude = [...yamlBlock(ws, 'minimumReleaseAgeExclude').matchAll(/^\s+-\s*(\S+)/gm)].map((m) => m[1]);
    // Only our own bundler, pinned to the exact release the framework requires.
    const range = JSON.parse(read('packages', 'cli', 'package.json')).dependencies.pledgepack as string;
    expect(exclude).toEqual([`pledgepack@${range.replace(/^\^/, '')}`]);
  });

  it('audit.yml runs pnpm audit --audit-level=high on push, PR and a weekly schedule', () => {
    const wf = read('.github', 'workflows', 'audit.yml');
    const on = yamlBlock(wf, 'on');
    expect(on).toMatch(/^\s{2}push:/m);
    expect(on).toMatch(/^\s{2}pull_request:/m);
    expect(on).toMatch(/cron:\s*"[^"]+"/);
    const job = jobBlock(wf, 'npm-audit');
    expect(job).toMatch(/pnpm install --frozen-lockfile/);
    expect(job).toMatch(/run:\s*pnpm audit --audit-level=high\s*$/m);
    // Must fail the run: no continue-on-error / `|| true` softening.
    expect(job).not.toMatch(/continue-on-error:\s*true|\|\|\s*true/);
  });
});

describe('SECURITY-100 #91/#92: orphaned modules and JS fallbacks are gone, not just unexported', () => {
  it('#91 the PSX tree, its orphaned edge/lambda/multi-region modules and the native crates no longer exist', () => {
    for (const p of [
      'packages/core/src/psx',
      'packages/core/native',
      'packages/vscode-psx',
      'packages/renderer-vue',
      'packages/renderer-solid',
      'packages/renderer-svelte',
    ]) expect(existsSync(join(repoRoot, p)), p).toBe(false);
  });

  it('#92 there is no downgrade KDF fallback left to keep at parity (no PBKDF2 path in any package source)', () => {
    const r = spawnSync('git', ['grep', '-l', '-i', 'pbkdf2', '--', 'packages/*/src/*.ts', 'packages/*/src/**/*.ts'], { cwd: repoRoot, encoding: 'utf-8' });
    const hits = r.stdout.split('\n').filter((f) => f && !f.endsWith('.test.ts'));
    expect(hits).toEqual([]);
  });
});

describe('ROADMAP goal 17: source comments cite live roadmap numbers only', () => {
  it('no package source references a deleted roadmap file or the old "Items N of the PledgeStack roadmap" numbering', () => {
    for (const f of ['docs/roadmap.md', 'docs/roadmap-issues.md', 'docs/seo-geo-roadmap.md']) {
      expect(existsSync(join(repoRoot, f)), f).toBe(false);
    }
    const r = spawnSync(
      'git',
      ['grep', '-n', '-i', '-E', 'docs/roadmap|roadmap-issues|seo-geo-roadmap|items? [0-9][0-9, –-]* of the pledgestack roadmap|roadmap item #?[0-9]',
        '--', 'packages/*/src/*.ts', 'packages/*/src/**/*.ts', 'packages/*/src/*.tsx', 'packages/*/src/**/*.tsx'],
      { cwd: repoRoot, encoding: 'utf-8' },
    );
    const hits = r.stdout.split('\n').filter((l) => l && !/\.test\.tsx?:/.test(l));
    expect(hits).toEqual([]);
  });
});

describe('ROADMAP goal 15: SESSION-LOG.md is archived as historical', () => {
  it('lives under docs/archive/ with a historical-figures header, and nothing links the old root path', () => {
    expect(existsSync(join(repoRoot, 'SESSION-LOG.md'))).toBe(false);
    const log = read('docs', 'archive', 'SESSION-LOG.md');
    expect(log.slice(0, 400)).toMatch(/Archived 2026-12-11.*historical record/s);
    const r = spawnSync('git', ['grep', '-n', '-E', '\\]\\((\\.\\./|\\./)?SESSION-LOG\\.md', '--', '*.md'], { cwd: repoRoot, encoding: 'utf-8' });
    expect(r.stdout.split('\n').filter(Boolean)).toEqual([]);
  });
});

describe('ROADMAP goal 12: lint warnings fail CI', () => {
  it('the root lint script passes --max-warnings 0 and ci.yml runs it', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts.lint).toMatch(/eslint \. --max-warnings 0\b/);
    expect(jobBlock(read('.github', 'workflows', 'ci.yml'), 'lint-and-typecheck')).toMatch(/run:\s*pnpm lint\s*$/m);
  });
});

describe('ROADMAP goal 4: security-test checker runs in CI', () => {
  it('ci.yml runs scripts/check-security-tests.mjs without softening', () => {
    expect(existsSync(join(repoRoot, 'scripts', 'check-security-tests.mjs'))).toBe(true);
    const job = jobBlock(read('.github', 'workflows', 'ci.yml'), 'lint-and-typecheck');
    expect(job).toMatch(/run:\s*node scripts\/check-security-tests\.mjs\s*$/m);
    expect(job).not.toMatch(/continue-on-error:\s*true|\|\|\s*true/);
  });
});

describe('ROADMAP goal 18: e2e smoke runs on Linux and Windows for every PR', () => {
  const ci = read('.github', 'workflows', 'ci.yml');
  const job = jobBlock(ci, 'e2e-smoke');

  it('the job runs e2e-smoke.mjs on an ubuntu + windows matrix, triggered on pull_request', () => {
    expect(yamlBlock(ci, 'on')).toMatch(/^\s{2}pull_request:/m);
    expect(job).toMatch(/os:\s*\[[^\]]*ubuntu-latest[^\]]*\]/);
    expect(job).toMatch(/os:\s*\[[^\]]*windows-latest[^\]]*\]/);
    expect(job).toMatch(/runs-on:\s*\$\{\{\s*matrix\.os\s*\}\}/);
    expect(job).toMatch(/run:\s*node scripts\/e2e-smoke\.mjs\s*$/m);
    expect(job).not.toMatch(/continue-on-error:\s*true/);
  });

  it('runs Linux with the published pledgepack from npm (pledgepack ROADMAP-2 #190); only Windows builds it from source', () => {
    // Every source-build step is Windows-only, and so is the override:
    // pledgepack 0.5.0's postinstall cannot extract its zip under pwsh 7.
    const steps = job.split(/\n\s+- /).filter((s) => /pledgeandgrow\/pledgepack|cargo build|setup-pledgepack-zig/.test(s));
    expect(steps.length).toBe(3);
    for (const step of steps) expect(step).toMatch(/if:\s*runner\.os == 'Windows'/);
    expect(job).toMatch(/PLEDGEPACK_BINARY:\s*\$\{\{\s*runner\.os == 'Windows' && .* \|\| ''\s*\}\}/);
  });

  it('installs Chromium so e2e-smoke can load the built pages in a browser', () => {
    expect(job).toMatch(/run:\s*npx playwright install --with-deps chromium\s*$/m);
    const smoke = read('scripts', 'e2e-smoke.mjs');
    expect(smoke).toContain('checkPagesInBrowser(');
  });

  it('e2e-smoke.mjs passes the environment (and PLEDGEPACK_BINARY) through to the CLI it spawns', () => {
    const smoke = read('scripts', 'e2e-smoke.mjs');
    expect(smoke).toMatch(/env:\s*\{\s*\.\.\.process\.env/);
    expect(smoke).toMatch(/process\.env\.PLEDGEPACK_BINARY/);
  });
});

describe('ROADMAP-2 goals 117, 124 and 151: dev-loop budgets and the audit diff run in CI', () => {
  const ci = read('.github', 'workflows', 'ci.yml');

  it('117: the dev-startup job runs scripts/dev-startup.mjs with a 1500 ms budget against a built pledgepack', () => {
    const job = jobBlock(ci, 'dev-startup');
    expect(job).toMatch(/run:\s*node scripts\/dev-startup\.mjs\s*$/m);
    expect(job).toMatch(/DEV_STARTUP_BUDGET_MS:\s*"1500"/);
    expect(job).toMatch(/run:\s*cargo build --release --bin pledge\s*$/m);
    expect(job).toMatch(/PLEDGEPACK_BINARY:.*pledgepack\/target\/release\/pledge/);
    expect(job).not.toMatch(/continue-on-error:\s*true/);
    const script = read('scripts', 'dev-startup.mjs');
    expect(script).toMatch(/DEV_STARTUP_BUDGET_MS/);
    expect(script).toMatch(/process\.exit(Code\s*=\s*1|\(1\))/);
  });

  it('124: the test-duration job runs the fast loop with a 75 s budget, then the slow files', () => {
    const job = jobBlock(ci, 'test-duration');
    expect(job).toMatch(/run:\s*node scripts\/test-loop\.mjs --budget 75000\s*$/m);
    expect(job).toMatch(/run:\s*node scripts\/test-loop\.mjs --slow\s*$/m);
    expect(job).not.toMatch(/continue-on-error:\s*true/);
    expect(read('package.json')).toMatch(/"test":\s*"node scripts\/test-loop\.mjs"/);
    const slow = JSON.parse(read('test', 'slow-tests.json')) as { files: Array<{ file: string }> };
    expect(slow.files.length).toBeGreaterThan(0);
    for (const { file } of slow.files) expect(existsSync(join(repoRoot, file)), file).toBe(true);
  });

  it('124: the test budget grows with a slow runner, and still catches a loop that got slower', async () => {
    // The loop reads the build time the job just measured on the same runner.
    const job = jobBlock(ci, 'test-duration');
    expect(job).toMatch(/pnpm build:packages\s*\n\s*echo "TEST_LOOP_BUILD_MS=.*>> "\$GITHUB_ENV"/);
    expect(job.indexOf('TEST_LOOP_BUILD_MS')).toBeLessThan(job.indexOf('--budget 75000'));

    const { scaledBudget } = (await import(pathToFileURL(join(repoRoot, 'scripts', 'test-loop.mjs')).href)) as {
      scaledBudget: (budget: number, buildMs: number) => number;
    };
    // Normal or faster runner, or no measurement: the budget as written.
    for (const build of [28_000, 35_000, NaN, 0, -1]) expect(scaledBudget(75_000, build)).toBe(75_000);
    // The same commit (b8f2044) on two runners: 54.2 s and 80.7 s, both fine.
    expect(54_179).toBeLessThan(scaledBudget(75_000, 32_000));
    expect(80_657).toBeLessThan(scaledBudget(75_000, 50_000));
    // A loop 40% slower than that one fails on either runner.
    expect(54_179 * 1.4).toBeGreaterThan(scaledBudget(75_000, 32_000));
    expect(80_657 * 1.4).toBeGreaterThan(scaledBudget(75_000, 50_000));
    // However long the build took, the budget never exceeds 1.5 times.
    expect(scaledBudget(75_000, 600_000)).toBe(112_500);
  });

  it('151: the audit-diff job proves the fixture, diffs every starter against the PR base and comments', () => {
    const job = jobBlock(ci, 'audit-diff');
    expect(job).toMatch(/if:\s*github\.event_name == 'pull_request'/);
    expect(job).toMatch(/fetch-depth:\s*0/);
    expect(job).toMatch(/pull-requests:\s*write/);
    expect(job).toMatch(/run:\s*node scripts\/audit-diff-fixture\.mjs\s*$/m);
    expect(job).toMatch(/audit "\$t" --diff "origin\/\$BASE_REF" --markdown/);
    expect(job).toMatch(/gh pr comment "\$PR" --body-file audit-diff\.md/);
    // Only the comment step may fail softly (fork PRs get a read-only token).
    expect(job.match(/continue-on-error:\s*true/g) ?? []).toHaveLength(1);
    expect(job).toMatch(/Comment the audit diff[\s\S]*continue-on-error:\s*true/);
  });
});

describe('ROADMAP goal 92: the untested vscode-extension is removed, not left to rot', () => {
  it('the package, its build exclusion and its typecheck entry are gone, and the changelog records the removal', () => {
    expect(existsSync(join(repoRoot, 'packages', 'vscode-extension'))).toBe(false);
    expect(read('package.json')).not.toMatch(/pledgestack-vscode/);
    expect(read('scripts', 'typecheck-workspace.mjs')).not.toMatch(/vscode-extension/);
    expect(read('packages', 'cli', 'CHANGELOG.md')).toMatch(/`pledgestack-vscode`[^\n]*\*\*Migration:\*\*/);
  });
});

describe('ROADMAP goal 94: parser fuzz suites run in CI at a higher iteration count', () => {
  it('each parser has a fuzz suite and ci.yml runs them with FUZZ_RUNS=20000', () => {
    for (const f of [
      'packages/core/src/router/router.fuzz.test.ts',
      'packages/server/src/parsers.fuzz.test.ts',
      'packages/api/src/upload.fuzz.test.ts',
      'packages/bundler-pledgepack/src/manifest.fuzz.test.ts',
      'test/fuzz.ts',
    ]) expect(existsSync(join(repoRoot, f)), f).toBe(true);
    const job = jobBlock(read('.github', 'workflows', 'ci.yml'), 'fuzz');
    expect(job).toMatch(/FUZZ_RUNS:\s*"20000"/);
    expect(job).toMatch(/run:\s*npx vitest run .*fuzz\.test\s*$/m);
  });
});

describe('ROADMAP goal 95: coverage floors cover server, auth and client and only ratchet up', () => {
  it('check-coverage-floors.mjs guards client too, at or above the 2026-12-11 baseline floors', () => {
    const src = read('scripts', 'check-coverage-floors.mjs');
    const floor = (pkg: string) => {
      const m = src.match(new RegExp(`'packages/${pkg}/src/':\\s*\\{\\s*statements:\\s*(\\d+),\\s*branches:\\s*(\\d+),\\s*functions:\\s*(\\d+),\\s*lines:\\s*(\\d+)`));
      expect(m, pkg).not.toBeNull();
      return m!.slice(1).map(Number);
    };
    const baseline: Record<string, number[]> = {
      server: [62, 58, 65, 64],
      auth: [55, 50, 46, 58],
      api: [72, 65, 64, 75],
      client: [21, 22, 18, 22],
    };
    for (const [pkg, min] of Object.entries(baseline)) {
      floor(pkg).forEach((v, i) => expect(v, `${pkg}[${i}]`).toBeGreaterThanOrEqual(min[i]));
    }
  });
});

describe('ROADMAP goals 13, 16, 90, 99: docs are generated or checked, not typed', () => {
  const docs = ['README.md', 'AUDIT-STATUS.md', 'docs/guides/README.md', 'docs/guides/dashboards.md', 'docs/guides/portals.md', 'docs/guides/shops.md', 'docs/ops-hardening.md', 'docs/releasing.md', 'docs/security-review-scope.md', 'docs/security.md', 'docs/architecture.md'];

  it('#13 no hand-typed test or package counts outside the generated status page', () => {
    const typed = /\b\d{3,}\s+(tests?|passing|test files|files, \d+ tests)\b|\b\d+ (public )?packages\b/i;
    for (const d of docs) {
      const hits = read(d).split('\n').filter((l) => typed.test(l));
      expect(hits, d).toEqual([]);
    }
    expect(read('docs/status/STATUS.md')).toContain('Generated by `scripts/gen-status.mjs`');
    expect(read('ROADMAP.md')).toContain('<!-- status:start (generated by scripts/gen-status.mjs; do not edit) -->');
    expect(read('.github/workflows/ci.yml')).toContain('node scripts/gen-status.mjs --check');
  });

  it('#16/#90 every relative link in the README, guides and ops docs resolves', () => {
    for (const d of docs) {
      const base = dirname(join(repoRoot, d));
      for (const m of read(d).matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1].split('#')[0];
        if (!target || /^[a-z]+:/i.test(target)) continue;
        expect(existsSync(join(base, target)), `${d} → ${m[1]}`).toBe(true);
      }
    }
  });

  it('#99 the ops checklist covers headers, TLS, secrets, backups and sandboxing, and names only real commands and config keys', async () => {
    const ops = read('docs/ops-hardening.md');
    for (const topic of ['Headers and TLS', 'Secrets', 'sandbox', 'Back up']) expect(ops).toContain(topic);
    const { COMMAND_NAMES } = await import('../../cli/src/help');
    for (const m of ops.matchAll(/`pledge ([a-z-]+)/g)) expect(COMMAND_NAMES, m[0]).toContain(m[1]);
    const config = read('packages/shared/src/config.ts');
    for (const key of ['trustedProxies', 'onionLocation', 'sandbox', 'fullIpLogging', 'security?:']) expect(config, key).toContain(key);
  });
});

describe('the default template ships no client JS on its static pages', () => {
  const tpl = join(repoRoot, 'packages', 'create-pledge-app', 'templates', 'default');
  const appFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? appFiles(join(dir, e.name)) : /\.[jt]sx?$/.test(e.name) ? [join(dir, e.name)] : [],
    );

  it("is `hydration: 'islands'` with no islands, and no page opts back into full hydration", () => {
    expect(readFileSync(join(tpl, 'pledge.config.ts'), 'utf8')).toMatch(/^\s*hydration:\s*'islands',/m);
    for (const file of appFiles(join(tpl, 'app'))) {
      const src = readFileSync(file, 'utf8');
      expect(file, 'an island would ship JS').not.toMatch(/\.(island|sprout)\.[jt]sx?$/);
      expect(src, file).not.toMatch(/export\s+const\s+hydration\s*=\s*['"]full['"]/);
      // Server-rendered with no JS, an event handler would silently do nothing.
      expect(src, file).not.toMatch(/\bon[A-Z][A-Za-z]+=\{/);
    }
  });

  it('e2e-smoke fails the build when GET / ships a script', () => {
    expect(read('scripts', 'e2e-smoke.mjs')).toMatch(/GET \/ ships client JS/);
  });
});

describe('ROADMAP-4 goal 308: release notes for users', () => {
  it('lists what breaks, also from versions that never reached npm, and is up to date', async () => {
    const gen = await import(pathToFileURL(join(repoRoot, 'scripts', 'gen-changelog.mjs')).href) as {
      changesOf(log: string, version: string): Array<{ section: string; text: string }>;
      breakingParts(change: { section: string; text: string }): string[];
    };
    const log = '# x\n\n## 2.0.0\n\n### Minor Changes\n\n- abcdef1: New thing:\n\n  - **Breaking:** old is gone.\n    Use new.\n  - harmless\n\n- Updated dependencies [abcdef1]\n\n## 1.0.0\n\n- **Breaking:** other\n';
    const changes = gen.changesOf(log, '2.0.0');
    expect(changes).toHaveLength(1);
    expect(changes.flatMap(gen.breakingParts)).toEqual(['**Breaking:** old is gone.\n  Use new.']);
    expect(read('docs', 'releases', '0.3.2.md')).toMatch(/## What breaks[\s\S]*passkeys-first[\s\S]*## How to upgrade/);
    const run = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'gen-changelog.mjs'), '--check'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
  });
});
