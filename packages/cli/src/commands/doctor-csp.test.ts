import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { CspReportCollector, cspReportFile, parseCspReports } from 'pledgestack-server';
import { checkCspReports, type Diagnostic } from './doctor';

/** ROADMAP-2 goal 144 — `pledge doctor` summarizes CSP / Trusted Types reports. */
describe('pledge doctor: CSP reports', () => {
  let root: string;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('passes with no reports and warns with the grouped violations', async () => {
    root = mkdtempSync(join(tmpdir(), 'pledge-doctor-csp-'));
    const config = { rootDir: root, outDir: '.pledge' } as PledgeConfig;
    const none: Diagnostic[] = [];
    await checkCspReports(config, none);
    expect(none).toEqual([{ level: 'ok', category: 'CSP reports', message: 'No CSP or Trusted Types violations reported' }]);

    const c = new CspReportCollector({ file: cspReportFile(root, '.pledge') });
    c.record(parseCspReports(JSON.stringify({ 'csp-report': { 'document-uri': 'https://a.example/x', 'effective-directive': 'script-src-elem', 'blocked-uri': 'inline' } })));
    const diags: Diagnostic[] = [];
    await checkCspReports(config, diags);
    expect(diags[0]).toMatchObject({ level: 'warning', message: '1 violation report(s) in 1 group(s)' });
    expect(diags[1].message).toBe('CSP script-src-elem blocked inline on /x ×1');
  });
});
