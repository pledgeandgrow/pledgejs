import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const verify = vi.fn<(p: string) => boolean>();
vi.mock('pledgestack-server', () => ({ verifySbomSignature: (p: string) => verify(p) }));

import { strictSbomCheck } from './sbom-verify';

describe('strictSbomCheck (bug 24: verify the SBOM that ships)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pledge-sbom-'));
    mkdirSync(join(root, '.pledge'));
    verify.mockReset();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('skips unsigned SBOMs', async () => {
    writeFileSync(join(root, '.pledge', 'bom.cdx.json'), '{}');
    await expect(strictSbomCheck(root, '.pledge')).resolves.toBeUndefined();
    expect(verify).not.toHaveBeenCalled();
  });

  it('throws when a signed SBOM does not verify', async () => {
    writeFileSync(join(root, '.pledge', 'bom.cdx.json'), '{}');
    writeFileSync(join(root, '.pledge', 'bom.cdx.json.sig'), 'x');
    verify.mockReturnValue(false);
    await expect(strictSbomCheck(root, '.pledge')).rejects.toThrow(/bom\.cdx\.json/);
  });

  it('passes when signatures verify', async () => {
    writeFileSync(join(root, '.pledge', 'bom.spdx.json'), '{}');
    writeFileSync(join(root, '.pledge', 'bom.spdx.json.sig'), 'x');
    verify.mockReturnValue(true);
    await expect(strictSbomCheck(root, '.pledge')).resolves.toBeUndefined();
    expect(verify).toHaveBeenCalledWith(join(root, '.pledge', 'bom.spdx.json'));
  });
});
