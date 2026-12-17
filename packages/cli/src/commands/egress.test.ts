import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { egressCommand, egressProposals, serviceLabel } from './egress';
import { loadConfig } from '../config-loader';

let dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

describe('pledge egress', () => {
  it('proposes the learned hosts egress.allow lacks, and --write approves them in pledge.egress.json', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-egress-'));
    dirs.push(root);
    mkdirSync(join(root, '.pledge'));
    writeFileSync(join(root, '.pledge', 'egress-learned.json'), JSON.stringify({ schema: 'pledge-egress-learned/v1', hosts: [
      { host: 'api.stripe.com', routes: ['app/api/pay/route.ts'], firstSeen: 'x', lastSeen: '2026-12-16T10:00:00.000Z', count: 2 },
      { host: 'already.example', routes: [], firstSeen: 'x', lastSeen: '2026-12-16T10:00:00.000Z', count: 1 },
    ] }));
    writeFileSync(join(root, 'pledge.config.mjs'), "export default { egress: { allow: ['already.example'] } };\n");
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const config = await loadConfig(root);
    expect(await egressProposals(config)).toEqual([{ host: 'api.stripe.com', service: 'Stripe', routes: ['app/api/pay/route.ts'], count: 2, lastSeen: '2026-12-16T10:00:00.000Z' }]);
    expect(await egressCommand(config, { write: true })).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'pledge.egress.json'), 'utf8'))).toEqual({ allow: ['api.stripe.com'] });
    // The loader merges the approved file into egress.allow: nothing left to propose.
    const after = await loadConfig(root);
    expect(after.egress?.allow).toEqual(expect.arrayContaining(['already.example', 'api.stripe.com']));
    expect(await egressProposals(after)).toEqual([]);
    writeFileSync(join(root, 'pledge.egress.json'), JSON.stringify({ allow: ['ok.example', 'bad host'] }));
    await expect(loadConfig(root)).rejects.toThrow(/pledge\.egress\.json/);
  });

  it('labels well-known services', () => {
    expect(serviceLabel('api.stripe.com')).toBe('Stripe');
    expect(serviceLabel('smtp.sendgrid.net:587')).toBe('SendGrid');
    expect(serviceLabel('evilstripe.com')).toBeUndefined();
    void ({} as PledgeConfig);
  });
});
