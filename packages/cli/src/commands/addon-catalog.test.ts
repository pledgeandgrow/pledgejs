import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADDONS, NON_ADDON_EXPORTS, GENERATORS, formatAddonCatalog } from './addon-catalog';
import { addCommand } from './add';

const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { exports: Record<string, unknown> };

describe('add-on catalog', () => {
  it('lists exactly the add-on subpaths pledgestack exports', () => {
    const exported = Object.keys(pkg.exports).filter((k) => !NON_ADDON_EXPORTS.has(k)).map((k) => k.slice(2)).sort();
    expect(ADDONS.map((a) => a.subpath).sort()).toEqual(exported);
    for (const k of NON_ADDON_EXPORTS) expect(Object.keys(pkg.exports)).toContain(k);
  });

  it('names every generator addCommand accepts', () => {
    for (const g of GENERATORS) expect(['resource', 'auth', 'payments']).toContain(g.usage.split(' ')[2]);
  });

  it('prints the catalog for `pledge add list` (exit 0) and bare `pledge add` (exit 1)', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(addCommand(['list'])).toBe(0);
      expect(addCommand([])).toBe(1);
      const out = String(log.mock.calls[0][0]);
      expect(out).toBe(formatAddonCatalog());
      expect(out).toContain('pledgestack/kit/chart');
      expect(out).toContain('(experimental)');
      expect(out).toContain('pledge add payments');
    } finally {
      log.mockRestore();
    }
  });
});
