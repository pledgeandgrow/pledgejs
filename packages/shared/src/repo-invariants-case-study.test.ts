/**
 * The ops-console case study (examples/ops-console): CI builds it strictly
 * and runs its unit tests, restore drill and browser suite; the suite uses
 * the installed Chrome and covers the security claims the case study makes.
 * Kept in its own file so parallel branches merge cleanly.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(repoRoot, ...p), 'utf-8').replace(/\r\n/g, '\n');
const app = (...p: string[]) => join('examples', 'ops-console', ...p);

function jobBlock(src: string, job: string): string {
  const start = src.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
  if (start < 0) return '';
  const rest = src.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:\s*$/m);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

describe('case study: ops console', () => {
  it('is a workspace package built in strict mode', () => {
    expect(read('pnpm-workspace.yaml')).toMatch(/^\s+- "examples\/\*"$/m);
    expect(read(app('pledge.config.ts'))).toContain("security: 'strict'");
    expect(JSON.parse(read(app('package.json'))).name).toBe('ops-console');
  });

  it('ci.yml runs the whole case study with pledgepack and the installed Chrome', () => {
    const job = jobBlock(read('.github/workflows/ci.yml'), 'ops-console');
    expect(job).toContain('cargo build --release --bin pledge');
    expect(job).toContain('pnpm build:packages');
    expect(job).toContain('PLEDGEPACK_BINARY:');
    expect(job).toContain('node scripts/ops-console-e2e.mjs');
    // No browser download: the suite uses the runner's Google Chrome.
    expect(job).not.toContain('playwright install');
    expect(read('package.json')).toContain('"test:ops-console": "node scripts/ops-console-e2e.mjs"');
  });

  it('the e2e script checks the JS budget, then runs unit tests, the drill and Playwright', () => {
    const s = read('scripts/ops-console-e2e.mjs');
    expect(s).toContain('all routes within their JS budget');
    expect(s).toContain("'--maxWorkers=2'");
    expect(s).toContain('scripts/restore-drill.mjs');
    expect(s).toContain('@playwright/test/cli.js');
  });

  it('the Playwright suite uses channel chrome and covers the claimed behaviours', () => {
    expect(read(app('playwright.config.ts'))).toContain("channel: 'chrome'");
    const spec = read(app('e2e', 'console.spec.ts'));
    for (const title of [
      'login: wrong password is refused',
      'role denial: a viewer sees no actions',
      'two-person rule',
      'PII is masked until a support agent reveals it',
      'audit: every sensitive step is recorded',
    ]) expect(spec).toContain(title);
  });

  it('ships its friction log, case study, env example and restore drill', () => {
    for (const f of ['FRICTION.md', 'CASE-STUDY.md', '.env.example', 'scripts/restore-drill.mjs', 'scripts/backup.mjs', 'Dockerfile', 'docker-compose.yml']) {
      expect(existsSync(join(repoRoot, app(f))), f).toBe(true);
    }
    // The example's secrets are generated test values, labelled as such.
    expect(read(app('.env.example'))).toContain('GENERATED TEST VALUE');
  });
});
