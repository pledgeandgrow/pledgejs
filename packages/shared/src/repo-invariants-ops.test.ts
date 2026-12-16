/**
 * ROADMAP-2 sections G and H (goals 181–200): the CI jobs and checks that
 * prove operations and quality goals exist and run what they claim. Kept
 * apart from repo-invariants.test.ts so the two roadmap branches merge
 * cleanly.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(repoRoot, ...p), 'utf-8').replace(/\r\n/g, '\n');

/** A workflow job's body: from `  <job>:` to the next job at the same indent. */
function jobBlock(src: string, job: string): string {
  const start = src.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
  if (start < 0) return '';
  const rest = src.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:\s*$/m);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

describe('goal 187: the restore drill runs every week', () => {
  it('restore-drill.yml is scheduled, builds and runs scripts/restore-drill.mjs', () => {
    const wf = read('.github/workflows/restore-drill.yml');
    expect(wf).toMatch(/schedule:\s*\n\s*- cron: "[^"]+"/);
    expect(wf).toContain('workflow_dispatch');
    const job = jobBlock(wf, 'restore-drill');
    expect(job).toContain('pnpm build:packages');
    expect(job).toContain('node scripts/restore-drill.mjs');
    expect(existsSync(join(repoRoot, 'scripts/restore-drill.mjs'))).toBe(true);
    expect(read('docs/deploy/backups.md')).toContain('scripts/restore-drill.mjs');
  });
});

describe('section H: quality.yml runs on every pull request', () => {
  const wf = read('.github/workflows/quality.yml');

  it('triggers on pull requests', () => {
    expect(wf).toMatch(/on:\s*\n(?:.*\n)*?\s+pull_request:/);
  });

  it('#193 the e2e suite runs in a chromium / firefox / webkit matrix', () => {
    const job = jobBlock(wf, 'cross-browser');
    expect(job).toMatch(/browser: \[chromium, firefox, webkit\]/);
    expect(job).toContain('npx playwright install --with-deps ${{ matrix.browser }}');
    expect(job).toContain('PLEDGE_E2E_BROWSERS: ${{ matrix.browser }}');
    expect(job).toContain('pnpm test:e2e');
    const config = read('playwright.config.ts');
    for (const b of ['chromium', 'firefox', 'webkit']) expect(config).toContain(`${b}: {`);
    expect(config).toContain('PLEDGE_E2E_BROWSERS');
  });

  it('#194 the a11y suite (axe + keyboard-only) is part of that e2e run', () => {
    const spec = read('e2e/a11y/kit-a11y.spec.ts');
    expect(spec).toContain('every kit component passes axe');
    expect(spec).toContain('keyboard only: <Form>');
    expect(spec).toContain('keyboard only: <DataTable>');
    expect(read('playwright.config.ts')).toContain("testDir: './e2e'");
  });

  it('#192 the mutation job enforces the minimum score', async () => {
    expect(jobBlock(wf, 'mutation')).toContain('node scripts/mutation-check.mjs');
    const m = (await import(pathToFileURL(join(repoRoot, 'scripts/mutation-check.mjs')).href)) as { MIN_SCORE: number; TARGETS: Array<{ name: string; file: string; tests: string[] }> };
    expect(m.MIN_SCORE).toBeGreaterThanOrEqual(90);
    expect(m.TARGETS.map((t) => t.name)).toEqual(expect.arrayContaining(['csrf', 'session', 'step-up', 'open-redirect']));
    for (const t of m.TARGETS) for (const f of [t.file, ...t.tests]) expect(existsSync(join(repoRoot, f)), f).toBe(true);
  });

  it('#195 #196 web vitals and the load test run with thresholds', () => {
    const job = jobBlock(wf, 'perf');
    expect(job).toContain('node scripts/web-vitals.mjs');
    expect(job).toContain('node scripts/load-test.mjs');
    const baseline = JSON.parse(read('perf/web-vitals-baseline.json'));
    expect(baseline.budgets).toEqual({ lcpMs: 2500, cls: 0.1, inpMs: 200 });
    expect(Object.keys(baseline.starters ?? {})).toContain('default');
    expect(read('scripts/load-test.mjs')).toContain("LOAD_P99_MS ?? 250");
  });

  it('#197 the soak job is scheduled and records heap growth', () => {
    const soak = read('.github/workflows/soak.yml');
    expect(soak).toMatch(/schedule:\s*\n\s*- cron: "[^"]+"/);
    const job = jobBlock(soak, 'soak');
    expect(job).toContain('node scripts/load-test.mjs --soak');
    expect(job).toContain('soak-result.json');
  });

  it('#198 #199 docs examples and the API report are checked', () => {
    const job = jobBlock(wf, 'docs-and-api');
    expect(job).toContain('node scripts/check-docs-examples.mjs');
    expect(job).toMatch(/node scripts\/api-report\.mjs\s*\n/);
    expect(job).not.toContain('--update');
  });
});

describe('#198 docs-example checker', () => {
  it('finds blocks with their directives and adds framework imports', async () => {
    const m = (await import(pathToFileURL(join(repoRoot, 'scripts/check-docs-examples.mjs')).href)) as {
      extractBlocks(file: string, text: string): Array<{ lang: string; line: number; mode: string; reason: string; setup: string; code: string }>;
      withAutoImports(src: string): string;
      docFiles(): string[];
    };
    const blocks = m.extractBlocks('x.md', [
      '# T', '', '<!-- docs-example: compile-only — needs Redis -->', '<!-- docs-example-setup', 'const a = 1;', '-->', '```ts', 'use(a);', '```', '', '```sh', 'pledge dev', '```',
    ].join('\n'));
    expect(blocks).toMatchObject([
      { lang: 'ts', line: 7, mode: 'compile-only', reason: 'needs Redis', setup: 'const a = 1;\n', code: 'use(a);' },
      { lang: 'sh', line: 11, mode: 'run', code: 'pledge dev' },
    ]);
    const src = m.withAutoImports("export default defineConfig({});\nconst s = defineSchema('t', { id: f.id() });");
    expect(src).toContain("import { defineConfig } from 'pledgestack';");
    expect(src).toContain("import { defineSchema, f } from 'pledgestack/kit';");
    expect(m.withAutoImports("import { defineConfig } from 'pledgestack';\ndefineConfig({});")).not.toMatch(/^import \{ defineConfig \} from 'pledgestack';\nimport/);
    expect(m.docFiles()).toEqual(expect.arrayContaining(['README.md', 'docs/guides/dashboards.md', 'docs/deploy/zero-downtime.md']));
  });
});

describe('#199 API reports', () => {
  it('every public package has a committed report', async () => {
    const m = (await import(pathToFileURL(join(repoRoot, 'scripts/api-report.mjs')).href)) as { publicEntries(): Array<{ name: string }>; reportFile(n: string): string };
    const pkgs = m.publicEntries();
    // Only pledgestack and create-pledge-app are published; the add-ons are subpaths of pledgestack.
    expect(pkgs.map((p) => p.name).sort()).toEqual(['create-pledge-app', 'pledgestack']);
    for (const p of pkgs) expect(existsSync(m.reportFile(p.name)), p.name).toBe(true);
    const report = read('api/pledgestack.api.md');
    expect(report).toContain('## `pledgestack/secret`');
    expect(report).toContain('function secret<T>(value: T, label?: string): Secret<T>;');
  });
});

describe('goals 188–190, 200: docs the roadmap points at exist', () => {
  it('deploy docs, the edge proposal and the 1.0 readiness review', () => {
    for (const f of ['docs/deploy/targets.md', 'docs/deploy/zero-downtime.md', 'docs/deploy/backups.md', 'docs/deploy/edge-decision.md', 'docs/status/1.0-readiness.md']) {
      expect(existsSync(join(repoRoot, f)), f).toBe(true);
    }
    expect(read('docs/deploy/edge-decision.md')).toContain("needs the maintainer's decision");
    expect(read('docs/status/1.0-readiness.md')).toMatch(/Sign-off/);
  });
});
