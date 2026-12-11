import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig } from './config-loader';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('loadConfig', () => {
  it('loads pledge.config.mjs by file URL (absolute Windows paths are not ESM specifiers)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-cfg-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'pledge.config.mjs'), "export default { port: 4321 };\n");
    const config = await loadConfig(dir);
    expect(config.port).toBe(4321);
  });
});
