import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { removeDevTransformCaches } from './index';

describe('pledge build removes dev transform caches from app code', () => {
  it('deletes every .pledge-cache directory under app/ (so the policy graph never scans dev artifacts) and keeps sources', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-devcache-'));
    try {
      mkdirSync(join(root, 'app', 'blog', '.pledge-cache'), { recursive: true });
      mkdirSync(join(root, 'app', '.pledge-cache'), { recursive: true });
      writeFileSync(join(root, 'app', 'blog', '.pledge-cache', 'page.1.js'), 'eval("x")');
      writeFileSync(join(root, 'app', 'blog', 'page.tsx'), 'export default () => null;');
      const removed = await removeDevTransformCaches(root);
      expect(removed).toHaveLength(2);
      expect(existsSync(join(root, 'app', 'blog', '.pledge-cache'))).toBe(false);
      expect(existsSync(join(root, 'app', 'blog', 'page.tsx'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
